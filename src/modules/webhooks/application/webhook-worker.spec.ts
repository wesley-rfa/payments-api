import { Logger } from '@nestjs/common';
import type { AppConfigService } from '../../../config/app-config.service.js';
import type { AttemptOutcome } from '../domain/backoff.js';
import type {
  AttemptRecord,
  ClaimedDelivery,
  ClaimOptions,
  WebhookDeliveryRepository,
} from '../domain/ports.js';
import type { SecretBox } from '../infrastructure/secret-box.js';
import type {
  WebhookRequest,
  WebhookSender,
} from '../infrastructure/webhook-sender.js';
import { LEASE_MARGIN_MS, WebhookWorker } from './webhook-worker.js';

const URL = 'https://shop.example/hooks?token=very-secret';

const delivery = (id: string, attempts = 0): ClaimedDelivery => ({
  id,
  endpointId: `ep-${id}`,
  merchantId: 'm-1',
  eventId: `evt-${id}`,
  eventType: 'payment.created',
  body: '{}',
  correlationId: 'req-1',
  attempts,
  url: URL,
  secretCiphertext: `cipher-${id}`,
  leaseToken: `token-${id}`,
});

function setup(
  options: {
    queue?: ClaimedDelivery[];
    settings?: Record<string, unknown>;
  } = {},
) {
  const queue = [...(options.queue ?? [])];
  const claims: ClaimOptions[] = [];
  const records: { id: string; token: string; record: AttemptRecord }[] = [];
  const repo = {
    claim: vi.fn((opts: ClaimOptions) => {
      claims.push(opts);
      return Promise.resolve(queue.splice(0, opts.limit));
    }),
    release: vi.fn().mockResolvedValue(undefined),
    recordAttempt: vi.fn((id: string, token: string, record: AttemptRecord) => {
      records.push({ id, token, record });
      return Promise.resolve(true);
    }),
  };
  let respond: (
    request: WebhookRequest,
    signal?: AbortSignal,
  ) => Promise<AttemptOutcome> = () =>
    Promise.resolve({ ok: true, statusCode: 200 });
  const sender = {
    send: vi.fn((r: WebhookRequest, s?: AbortSignal) => respond(r, s)),
  };
  const secrets = {
    decrypt: vi.fn((cipher: string) => {
      if (cipher === 'broken')
        throw new Error('Webhook secret could not be decrypted');
      return `whsec_${cipher}`;
    }),
  };
  const values: Record<string, unknown> = {
    WEBHOOK_WORKER_ENABLED: true,
    WEBHOOK_CONCURRENCY: 3,
    WEBHOOK_MAX_IN_FLIGHT_PER_ENDPOINT: 2,
    WEBHOOK_TIMEOUT_MS: 5_000,
    WEBHOOK_POLL_INTERVAL_MS: 60_000,
    WEBHOOK_MAX_ATTEMPTS: 3,
    WEBHOOK_RETRY_BASE_MS: 1_000,
    WEBHOOK_RETRY_MAX_MS: 10_000,
    ...options.settings,
  };
  const worker = new WebhookWorker(
    repo as unknown as WebhookDeliveryRepository,
    sender as unknown as WebhookSender,
    secrets as unknown as SecretBox,
    { get: (key: string) => values[key] } as unknown as AppConfigService,
  );
  return {
    worker,
    repo,
    sender,
    claims,
    records,
    setResponder: (fn: typeof respond) => (respond = fn),
  };
}

describe('WebhookWorker', () => {
  afterEach(() => vi.restoreAllMocks());

  it('claims only as many deliveries as it has free slots, with the lease and cap', async () => {
    const hold = Promise.withResolvers<AttemptOutcome>();
    const t = setup({
      queue: ['a', 'b', 'c', 'd', 'e'].map((id) => delivery(id)),
    });
    t.setResponder(() => hold.promise);
    await t.worker.fill();
    expect(t.claims[0]).toEqual({
      limit: 3,
      leaseMs: 5_000 + LEASE_MARGIN_MS,
      maxInFlightPerEndpoint: 2,
    });
    expect(t.sender.send).toHaveBeenCalledTimes(3);
    await t.worker.fill();
    expect(t.repo.claim).toHaveBeenCalledTimes(1);
    hold.resolve({ ok: true, statusCode: 200 });
    await t.worker.idle();
    await t.worker.beforeApplicationShutdown();
  });

  it('signs with the decrypted secret and records a success', async () => {
    const t = setup({ queue: [delivery('a')] });
    await t.worker.fill();
    await t.worker.idle();
    expect(t.sender.send.mock.calls[0]![0]).toMatchObject({
      deliveryId: 'a',
      eventId: 'evt-a',
      url: URL,
      secret: 'whsec_cipher-a',
    });
    expect(t.records).toEqual([
      {
        id: 'a',
        token: 'token-a',
        record: {
          at: expect.any(Date),
          statusCode: 200,
          error: null,
          next: { status: 'delivered' },
        },
      },
    ]);
    await t.worker.beforeApplicationShutdown();
  });

  it('schedules a retry with backoff, then gives up after the last attempt', async () => {
    const t = setup({ queue: [delivery('a', 0), delivery('b', 2)] });
    t.setResponder(() =>
      Promise.resolve({ ok: false, statusCode: 503, error: null }),
    );
    await t.worker.fill();
    await t.worker.idle();
    const byId = new Map(t.records.map((r) => [r.id, r.record]));
    const retry = byId.get('a')!.next;
    expect(retry.status).toBe('pending');
    expect(
      retry.status === 'pending' && retry.retryInMs,
    ).toBeGreaterThanOrEqual(500);
    expect(retry.status === 'pending' && retry.retryInMs).toBeLessThanOrEqual(
      1_000,
    );
    expect(byId.get('b')).toMatchObject({
      statusCode: 503,
      next: { status: 'dead' },
    });
    await t.worker.beforeApplicationShutdown();
  });

  it('counts a secret that cannot be decrypted as a failed attempt', async () => {
    const t = setup({
      queue: [{ ...delivery('a'), secretCiphertext: 'broken' }],
    });
    await t.worker.fill();
    await t.worker.idle();
    expect(t.sender.send).not.toHaveBeenCalled();
    expect(t.records[0]!.record).toMatchObject({
      statusCode: null,
      error: 'Webhook secret could not be decrypted',
      next: { status: 'pending' },
    });
    await t.worker.beforeApplicationShutdown();
  });

  it('never logs the endpoint URL', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'debug', 'error'] as const)
      vi.spyOn(Logger.prototype, level).mockImplementation((entry: unknown) => {
        lines.push(JSON.stringify(entry));
      });
    const t = setup({ queue: [delivery('a'), delivery('b')] });
    let n = 0;
    t.setResponder(() =>
      Promise.resolve(
        (n += 1) === 1
          ? { ok: true, statusCode: 200 }
          : { ok: false, statusCode: null, error: 'ECONNREFUSED' },
      ),
    );
    await t.worker.fill();
    await t.worker.idle();
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.join('\n')).not.toContain('shop.example');
    expect(lines.join('\n')).toContain('ep-a');
    await t.worker.beforeApplicationShutdown();
  });

  it('on shutdown aborts attempts still running after the wait and records none of them', async () => {
    const t = setup({ queue: [delivery('a')] });
    t.setResponder(
      (_r, signal) =>
        new Promise((resolve) =>
          signal?.addEventListener('abort', () =>
            resolve({ ok: false, statusCode: null, error: 'aborted' }),
          ),
        ),
    );
    await t.worker.fill();
    const started = Date.now();
    await t.worker.beforeApplicationShutdown();
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(t.records).toEqual([]);
  });

  it('gives back the leases of a claim that returns after shutdown began', async () => {
    const t = setup();
    const claim = Promise.withResolvers<ClaimedDelivery[]>();
    t.repo.claim.mockReturnValueOnce(claim.promise);
    const filling = t.worker.fill();
    const stopping = t.worker.beforeApplicationShutdown();
    claim.resolve([delivery('a')]);
    await filling;
    await stopping;
    expect(t.sender.send).not.toHaveBeenCalled();
    expect(t.repo.release).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'a', leaseToken: 'token-a' }),
    ]);
  });

  it('cuts a long error to the size of the column', async () => {
    const t = setup({ queue: [delivery('a')] });
    t.setResponder(() => Promise.reject(new Error('x'.repeat(2_000))));
    await t.worker.fill();
    await t.worker.idle();
    expect(t.records[0]!.record.error).toHaveLength(500);
    await t.worker.beforeApplicationShutdown();
  });

  it('does nothing when disabled', async () => {
    const t = setup({
      queue: [delivery('a')],
      settings: { WEBHOOK_WORKER_ENABLED: false },
    });
    t.worker.onApplicationBootstrap();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.repo.claim).not.toHaveBeenCalled();
    await t.worker.beforeApplicationShutdown();
  });

  it('keeps polling after a failed claim', async () => {
    const t = setup();
    t.repo.claim.mockRejectedValueOnce(new Error('db down'));
    await expect(t.worker.fill()).resolves.toBeUndefined();
    await t.worker.fill();
    expect(t.repo.claim).toHaveBeenCalledTimes(2);
    await t.worker.beforeApplicationShutdown();
  });
});
