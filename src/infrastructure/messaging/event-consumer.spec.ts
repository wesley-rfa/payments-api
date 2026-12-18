import type { ConsumeMessage } from 'amqplib';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { EventEnvelope } from '../../shared/events/event-envelope.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import {
  attemptOf,
  EventConsumer,
  type EventMeta,
  REPUBLISH_CONFIRM_TIMEOUT_MS,
  routeFailure,
} from './event-consumer.js';
import { FakeChannel } from './testing/fake-channel.spec-helper.js';

const envelope = {
  id: '0193e3a0-0000-7000-8000-000000000001',
  type: 'payment.created',
  version: 1,
  occurredAt: '2026-12-18T10:00:00.000Z',
  merchantId: '0193e3a0-0000-7000-8000-0000000000aa',
  sequence: 1,
};

const message = (
  body: unknown = envelope,
  headers: Record<string, unknown> = {},
): ConsumeMessage =>
  ({
    content: Buffer.from(
      typeof body === 'string' ? body : JSON.stringify(body),
    ),
    fields: { deliveryTag: 1, routingKey: 'payment.created' },
    properties: {
      messageId: envelope.id,
      type: 'payment.created',
      contentType: 'application/json',
      correlationId: 'req-1',
      timestamp: 1_797_588_000,
      headers,
    },
  }) as unknown as ConsumeMessage;

class TestConsumer extends EventConsumer {
  readonly topology = { name: 'test.consumer', patterns: ['payment.*'] };
  handled: EventEnvelope[] = [];
  metas: EventMeta[] = [];
  failWith: unknown = null;

  constructor(
    prisma: PrismaService,
    connection: RabbitMqConnection,
    config: AppConfigService,
  ) {
    super(prisma, connection, config);
  }

  protected handle(
    event: EventEnvelope,
    _tx: unknown,
    meta: EventMeta,
  ): Promise<void> {
    if (this.failWith) return Promise.reject(this.failWith);
    this.handled.push(event);
    this.metas.push(meta);
    return Promise.resolve();
  }
}

async function setup(options: { duplicate?: boolean; enabled?: boolean } = {}) {
  const channel = new FakeChannel();
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(options.duplicate ? 0 : 1),
  };
  const prisma = {
    $transaction: vi.fn((work: (t: typeof tx) => Promise<unknown>) => work(tx)),
  } as unknown as PrismaService;
  const connection = {
    channelModel: { createConfirmChannel: vi.fn().mockResolvedValue(channel) },
    onConnected: vi.fn((listener: () => unknown) => {
      void listener();
      return () => undefined;
    }),
  } as unknown as RabbitMqConnection;
  const settings: Record<string, unknown> = {
    EVENT_CONSUMERS_ENABLED: options.enabled ?? true,
    CONSUMER_PREFETCH: 2,
    CONSUMER_MAX_ATTEMPTS: 3,
    CONSUMER_RETRY_BASE_MS: 100,
  };
  const consumer = new TestConsumer(prisma, connection, {
    get: (key: string) => settings[key],
  } as unknown as AppConfigService);
  consumer.onApplicationBootstrap();
  await vi.waitFor(() => expect(channel.consume).toHaveBeenCalled());
  const deliver = channel.consume.mock.calls[0]![1] as (
    m: ConsumeMessage | null,
  ) => void;
  /** Delivers a message and answers the republish confirm (if any) with `confirm`. */
  const run = async (m: ConsumeMessage, confirm: unknown = null) => {
    deliver(m);
    await vi.waitFor(() =>
      expect(
        channel.ack.mock.calls.length +
          channel.nack.mock.calls.length +
          channel.sent.length,
      ).toBeGreaterThan(0),
    );
    for (const sent of channel.sent) sent.callback(confirm);
    await vi.waitFor(() =>
      expect(
        channel.ack.mock.calls.length + channel.nack.mock.calls.length,
      ).toBeGreaterThan(0),
    );
  };
  return { channel, consumer, tx, run, connection };
}

describe('routeFailure', () => {
  it('retries with a doubling delay, then dead-letters at the last attempt', () => {
    expect(routeFailure(1, false, 3, 100)).toEqual({
      to: 'retry',
      attempt: 2,
      delayMs: 100,
    });
    expect(routeFailure(2, false, 3, 100)).toEqual({
      to: 'retry',
      attempt: 3,
      delayMs: 200,
    });
    expect(routeFailure(3, false, 3, 100)).toEqual({ to: 'dlq', attempt: 3 });
  });

  it('keeps the attempt number for transient failures, even at the last attempt', () => {
    expect(routeFailure(3, true, 3, 100)).toEqual({
      to: 'retry',
      attempt: 3,
      delayMs: 400,
    });
  });
});

describe('attemptOf', () => {
  it('reads the attempt header, 1 by default', () => {
    expect(attemptOf(message())).toBe(1);
    expect(attemptOf(message(envelope, { 'x-attempt': 4 }))).toBe(4);
    expect(attemptOf(message(envelope, { 'x-attempt': 'junk' }))).toBe(1);
  });
});

describe('EventConsumer', () => {
  it('declares its topology, sets prefetch and consumes its queue', async () => {
    const { channel } = await setup();
    expect(channel.assertExchange).toHaveBeenCalled();
    expect(channel.prefetch).toHaveBeenCalledWith(2);
    expect(channel.consume.mock.calls[0]![0]).toBe('test.consumer');
  });

  it('does not subscribe when consumers are disabled', () => {
    const channel = new FakeChannel();
    const onConnected = vi.fn();
    const connection = { onConnected } as unknown as RabbitMqConnection;
    const consumer = new TestConsumer({} as PrismaService, connection, {
      get: () => false,
    } as unknown as AppConfigService);
    consumer.onApplicationBootstrap();
    expect(onConnected).not.toHaveBeenCalled();
    expect(channel.consume).not.toHaveBeenCalled();
  });

  it('records the event in the inbox, applies the effect and acks after the commit', async () => {
    const { channel, consumer, tx, run } = await setup();
    const m = message();
    await run(m);
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(consumer.handled).toEqual([envelope]);
    expect(consumer.metas).toEqual([{ correlationId: 'req-1' }]);
    expect(channel.ack).toHaveBeenCalledWith(m);
  });

  it('acks a duplicate without applying the effect again', async () => {
    const { channel, consumer, run } = await setup({ duplicate: true });
    await run(message());
    expect(consumer.handled).toEqual([]);
    expect(channel.ack).toHaveBeenCalled();
  });

  it('sends a failed message to the retry queue with a delay and the next attempt, then acks', async () => {
    const { channel, consumer, run } = await setup();
    consumer.failWith = new Error('bug');
    const m = message();
    await run(m);
    expect(channel.sent).toHaveLength(1);
    expect(channel.sent[0]).toMatchObject({
      queue: 'test.consumer.retry',
      content: m.content,
      options: {
        persistent: true,
        messageId: envelope.id,
        type: 'payment.created',
        contentType: 'application/json',
        correlationId: 'req-1',
        expiration: '100',
        headers: { 'x-attempt': 2, 'x-error': 'bug' },
      },
    });
    expect(channel.ack).toHaveBeenCalledWith(m);
  });

  it('dead-letters at the last attempt, without an expiration', async () => {
    const { channel, consumer, run } = await setup();
    consumer.failWith = new Error('still broken');
    await run(message(envelope, { 'x-attempt': 3 }));
    expect(channel.sent[0]).toMatchObject({
      queue: 'test.consumer.dlq',
      options: { headers: { 'x-attempt': 3, 'x-error': 'still broken' } },
    });
    expect(channel.sent[0]!.options).not.toHaveProperty('expiration');
  });

  it('counts a malformed message as a failed attempt', async () => {
    const { channel, run } = await setup();
    await run(message('{not json'));
    expect(channel.sent[0]).toMatchObject({
      queue: 'test.consumer.retry',
      options: {
        headers: {
          'x-attempt': 2,
          'x-error': expect.stringContaining('not JSON'),
        },
      },
    });
  });

  it('keeps the attempt number when the database is unavailable', async () => {
    const { channel, consumer, run } = await setup();
    consumer.failWith = Object.assign(new Error('pool'), { code: 'P2024' });
    await run(message(envelope, { 'x-attempt': 3 }));
    expect(channel.sent[0]).toMatchObject({
      queue: 'test.consumer.retry',
      options: { headers: { 'x-attempt': 3 } },
    });
  });

  it('returns the message to the queue when the republish is not confirmed', async () => {
    const { channel, consumer, run } = await setup();
    consumer.failWith = new Error('bug');
    const m = message();
    await run(m, new Error('message nacked'));
    expect(channel.ack).not.toHaveBeenCalled();
    expect(channel.nack).toHaveBeenCalledWith(m, false, true);
  });

  it('requeues a failed message when the republish is never confirmed', async () => {
    const { channel, consumer } = await setup();
    consumer.failWith = new Error('bug');
    const deliver = channel.consume.mock.calls[0]![1] as (
      m: ConsumeMessage,
    ) => void;
    vi.useFakeTimers();
    try {
      const m = message();
      deliver(m);
      await vi.waitFor(() => expect(channel.sent).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(REPUBLISH_CONFIRM_TIMEOUT_MS);
      expect(channel.nack).toHaveBeenCalledWith(m, false, true);
      expect(channel.ack).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps trying to subscribe when setup fails after a reconnect', async () => {
    const channel = new FakeChannel();
    channel.prefetch.mockRejectedValueOnce(new Error('broker busy'));
    let reconnect: () => unknown = () => undefined;
    const connection = {
      channelModel: {
        createConfirmChannel: vi.fn().mockResolvedValue(channel),
      },
      onConnected: vi.fn((listener: () => unknown) => {
        reconnect = listener;
        return () => undefined;
      }),
    } as unknown as RabbitMqConnection;
    const prisma = { $transaction: vi.fn() } as unknown as PrismaService;
    const consumer = new TestConsumer(prisma, connection, {
      get: (key: string) =>
        ({ EVENT_CONSUMERS_ENABLED: true, CONSUMER_PREFETCH: 2 })[key],
    } as unknown as AppConfigService);
    vi.useFakeTimers();
    try {
      consumer.onApplicationBootstrap();
      await reconnect();
      expect(channel.consume).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(channel.consume).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      await consumer.beforeApplicationShutdown();
    }
  });

  it('on shutdown cancels the subscription and closes the channel', async () => {
    const { channel, consumer } = await setup();
    await consumer.beforeApplicationShutdown();
    expect(channel.cancel).toHaveBeenCalledWith('ctag-1');
    expect(channel.close).toHaveBeenCalled();
  });
});
