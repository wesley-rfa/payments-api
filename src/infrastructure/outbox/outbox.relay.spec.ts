import type { AppConfigService } from '../../config/app-config.service.js';
import type {
  EventPublisher,
  OutgoingEvent,
  PublishOutcome,
} from '../messaging/event-publisher.js';
import type { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import { OutboxRelay, relayBackoffMs } from './outbox.relay.js';
import type { ClaimedEvent, OutboxRepository } from './outbox.repository.js';
import { truncateError } from './outbox.repository.js';

const row = (id: string, attempts = 0): ClaimedEvent => ({
  id,
  type: 'payment.created',
  schemaVersion: 1,
  merchantId: 'm-1',
  sequence: 1,
  occurredAt: new Date('2026-12-18T10:00:00.000Z'),
  payload: { paymentId: 'p-1', previousStatus: null, data: {} },
  correlationId: 'req-1',
  attempts,
});

function setup(
  options: {
    rows?: ClaimedEvent[];
    outcomes?: (events: readonly OutgoingEvent[]) => PublishOutcome[];
    connected?: boolean;
    enabled?: boolean;
  } = {},
) {
  const outbox = {
    claim: vi.fn().mockResolvedValue(options.rows ?? []),
    markPublished: vi.fn().mockResolvedValue(undefined),
    markFailed: vi.fn().mockResolvedValue(undefined),
    release: vi.fn().mockResolvedValue(undefined),
  };
  const publisher = {
    publish: vi.fn((events: readonly OutgoingEvent[]) =>
      Promise.resolve(
        options.outcomes?.(events) ??
          events.map((e) => ({ id: e.id, status: 'confirmed' as const })),
      ),
    ),
  };
  const settings: Record<string, unknown> = {
    OUTBOX_RELAY_ENABLED: options.enabled ?? true,
    OUTBOX_BATCH_SIZE: 100,
    OUTBOX_POLL_INTERVAL_MS: 500,
    OUTBOX_MAX_BACKOFF_MS: 60_000,
  };
  const relay = new OutboxRelay(
    outbox as unknown as OutboxRepository,
    publisher as unknown as EventPublisher,
    { isConnected: () => options.connected ?? true } as RabbitMqConnection,
    { get: (key: string) => settings[key] } as unknown as AppConfigService,
  );
  return { relay, outbox, publisher };
}

describe('relayBackoffMs', () => {
  it('doubles from 1 s and stops at the cap', () => {
    expect([1, 2, 3, 4].map((a) => relayBackoffMs(a, 60_000))).toEqual([
      1_000, 2_000, 4_000, 8_000,
    ]);
    expect(relayBackoffMs(20, 60_000)).toBe(60_000);
    expect(relayBackoffMs(3, 500)).toBe(500);
  });
});

describe('truncateError', () => {
  it('keeps short errors and cuts long ones to 500 characters', () => {
    expect(truncateError('short')).toBe('short');
    expect(truncateError('x'.repeat(600))).toHaveLength(500);
  });
});

describe('OutboxRelay.runOnce', () => {
  it('publishes the claimed rows as envelopes and marks them published', async () => {
    const { relay, outbox, publisher } = setup({ rows: [row('a'), row('b')] });
    await expect(relay.runOnce()).resolves.toEqual({
      claimed: 2,
      published: 2,
      failed: 0,
      released: 0,
    });
    const [events] = publisher.publish.mock.calls[0]!;
    expect(events[0]).toMatchObject({
      id: 'a',
      type: 'payment.created',
      correlationId: 'req-1',
    });
    expect(JSON.parse(events[0]!.body.toString())).toMatchObject({
      id: 'a',
      type: 'payment.created',
      version: 1,
      merchantId: 'm-1',
      sequence: 1,
      paymentId: 'p-1',
      occurredAt: '2026-12-18T10:00:00.000Z',
    });
    expect(outbox.markPublished).toHaveBeenCalledWith(['a', 'b']);
    expect(outbox.markFailed).not.toHaveBeenCalled();
  });

  it('counts an attempt with backoff for a rejected message, and releases unknown ones', async () => {
    const { relay, outbox } = setup({
      rows: [row('ok'), row('rejected', 2), row('unknown')],
      outcomes: () => [
        { id: 'ok', status: 'confirmed' },
        { id: 'rejected', status: 'rejected', error: 'NO_ROUTE' },
        { id: 'unknown', status: 'unknown', error: 'no confirm in time' },
      ],
    });
    await expect(relay.runOnce()).resolves.toEqual({
      claimed: 3,
      published: 1,
      failed: 1,
      released: 1,
    });
    expect(outbox.markPublished).toHaveBeenCalledWith(['ok']);
    expect(outbox.markFailed).toHaveBeenCalledWith(
      'rejected',
      'NO_ROUTE',
      4_000,
    );
    expect(outbox.release).toHaveBeenCalledWith(['unknown']);
  });

  it('does nothing while the broker is disconnected', async () => {
    const { relay, outbox } = setup({ rows: [row('a')], connected: false });
    await expect(relay.runOnce()).resolves.toMatchObject({ claimed: 0 });
    expect(outbox.claim).not.toHaveBeenCalled();
  });

  it('survives a failing claim', async () => {
    const { relay, outbox } = setup();
    outbox.claim.mockRejectedValueOnce(new Error('db busy'));
    await expect(relay.runOnce()).resolves.toMatchObject({ claimed: 0 });
  });

  it('survives failing bookkeeping (leases expire on their own)', async () => {
    const { relay, outbox } = setup({ rows: [row('a')] });
    outbox.markPublished.mockRejectedValueOnce(new Error('db gone'));
    await expect(relay.runOnce()).resolves.toMatchObject({ published: 1 });
  });
});

describe('OutboxRelay lifecycle', () => {
  afterEach(() => vi.useRealTimers());

  it('does not start when disabled', () => {
    vi.useFakeTimers();
    const { relay, outbox } = setup({ enabled: false });
    relay.onApplicationBootstrap();
    vi.advanceTimersByTime(5_000);
    expect(outbox.claim).not.toHaveBeenCalled();
  });

  it('runs rounds at the poll interval and stops on shutdown', async () => {
    vi.useFakeTimers();
    const { relay, outbox } = setup();
    relay.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(outbox.claim).toHaveBeenCalledTimes(2);
    await relay.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(outbox.claim).toHaveBeenCalledTimes(2);
  });

  it('starts the next round at once after a full batch', async () => {
    vi.useFakeTimers();
    const rows = Array.from({ length: 100 }, (_, i) => row(`r${i}`));
    const { relay, outbox } = setup();
    outbox.claim.mockResolvedValueOnce(rows);
    relay.onApplicationBootstrap();
    // Well under the 500 ms poll interval.
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(1);
    // The second round came without waiting the 500 ms poll interval.
    expect(outbox.claim).toHaveBeenCalledTimes(2);
    await relay.beforeApplicationShutdown();
  });

  it('backs off while the broker does not confirm, and resets once it does', async () => {
    vi.useFakeTimers();
    const rows = Array.from({ length: 100 }, (_, i) => row(`r${i}`));
    const unknown = (events: readonly OutgoingEvent[]) =>
      events.map((e) => ({
        id: e.id,
        status: 'unknown' as const,
        error: 'no confirm in time',
      }));
    const { relay, outbox, publisher } = setup({ rows, outcomes: unknown });
    relay.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    // A full batch that was not confirmed does not run again at once.
    await vi.advanceTimersByTimeAsync(999);
    expect(outbox.claim).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // 500 × 2
    expect(outbox.claim).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(outbox.claim).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // 500 × 4
    expect(outbox.claim).toHaveBeenCalledTimes(3);
    // The broker answers again: back to the poll interval.
    publisher.publish.mockImplementation((events: readonly OutgoingEvent[]) =>
      Promise.resolve(
        events.map((e) => ({ id: e.id, status: 'confirmed' as const })),
      ),
    );
    outbox.claim.mockResolvedValue([row('x')]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(outbox.claim).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(500);
    expect(outbox.claim).toHaveBeenCalledTimes(5);
    await relay.beforeApplicationShutdown();
  });

  it('shutdown waits at most 2 s for a stuck round', async () => {
    vi.useFakeTimers();
    const { relay, publisher, outbox } = setup({ rows: [row('a')] });
    publisher.publish.mockReturnValueOnce(new Promise(() => undefined));
    relay.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
    expect(outbox.claim).toHaveBeenCalled();
    const stopping = relay.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(stopping).resolves.toBeUndefined();
  });
});
