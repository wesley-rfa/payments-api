import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  type Channel,
  type ChannelModel,
  connect,
  type GetMessage,
} from 'amqplib';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { PaymentSummaryConsumer } from '../src/modules/payment-summary/payment-summary.consumer.js';
import { createTestApp } from './support/create-test-app.js';
import { type EventTap, openEventTap } from './support/event-tap.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { bearer, onboardMerchant } from './support/merchants.js';

const MAX_ATTEMPTS = 4;

describe('Failing event messages (e2e, feature 004)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let tap: EventTap;
  let model: ChannelModel;
  let channel: Channel;

  beforeAll(async () => {
    stack = await startIsolatedStack('dlq');
    app = await createTestApp(
      stack.env({
        CONSUMER_MAX_ATTEMPTS: String(MAX_ATTEMPTS),
        CONSUMER_RETRY_BASE_MS: '50',
      }),
    );
    http = app.getHttpServer();
    tap = await openEventTap(stack.rabbitmqUrl);
    model = await connect(stack.rabbitmqUrl);
    // The consumer declares its queues on start. A failed check closes the
    // channel it ran on, so each try uses a fresh one.
    await vi.waitFor(
      async () => {
        const probe = await model.createChannel();
        probe.on('error', () => undefined);
        await probe.checkQueue('payments.summary.dlq');
        await probe.close();
      },
      { timeout: 30_000, interval: 200 },
    );
    channel = await model.createChannel();
  }, 180_000);
  afterAll(async () => {
    await model?.close().catch(() => undefined);
    await tap?.close();
    await app?.close();
    await stack?.stop();
  });

  const dead: GetMessage[] = [];
  /** Takes everything in the dead-letter queue into `dead`. */
  const drainDeadLetters = async () => {
    for (;;) {
      const message = await channel.get('payments.summary.dlq', {
        noAck: true,
      });
      if (message === false) return;
      dead.push(message);
    }
  };

  const countOf = async (key: string) => {
    const res = await request(http)
      .get('/v1/payment-summary')
      .set('authorization', bearer(key));
    return ((res.body as { data: { count: number }[] }).data ?? []).reduce(
      (sum, row) => sum + row.count,
      0,
    );
  };

  const validEvent = (merchantId: string) => {
    const paymentId = randomUUID();
    const id = randomUUID();
    return {
      id,
      body: {
        id,
        type: 'payment.created',
        version: 1,
        occurredAt: new Date().toISOString(),
        merchantId,
        sequence: 1,
        paymentId,
        previousStatus: null,
        data: {
          payment: {
            id: paymentId,
            amount: 100,
            currency: 'BRL',
            status: 'pending',
          },
        },
      },
    };
  };

  it('SC-007: a message that always fails ends in the DLQ while 100 others are processed', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const poisonId = randomUUID();
    await tap.publish(
      'payment.created',
      Buffer.from('{"this is": "not an event"}'),
      {
        messageId: poisonId,
        type: 'payment.created',
        correlationId: 'corr-poison',
      },
    );
    for (let i = 0; i < 100; i += 1) {
      const event = validEvent(merchant.id);
      await tap.publish('payment.created', event.body, { messageId: event.id });
    }
    await vi.waitFor(async () => expect(await countOf(key)).toBe(100), {
      timeout: 10_000,
      interval: 100,
    });
    await vi.waitFor(
      async () => {
        await drainDeadLetters();
        expect(dead.some((m) => m.properties.messageId === poisonId)).toBe(
          true,
        );
      },
      { timeout: 10_000, interval: 100 },
    );
    const poison = dead.find((m) => m.properties.messageId === poisonId)!;
    expect(poison.content.toString()).toBe('{"this is": "not an event"}');
    expect(poison.properties).toMatchObject({
      messageId: poisonId,
      correlationId: 'corr-poison',
      deliveryMode: 2,
    });
    expect(poison.properties.headers).toMatchObject({
      'x-attempt': MAX_ATTEMPTS,
      'x-error': expect.stringContaining('Invalid event envelope'),
    });
  }, 30_000);

  it('a message that fails once is processed once and not dead-lettered', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const consumer = app.get(PaymentSummaryConsumer);
    const handle = vi
      .spyOn(consumer as unknown as { handle: () => Promise<void> }, 'handle')
      .mockRejectedValueOnce(new Error('flaky dependency'));
    const event = validEvent(merchant.id);
    await tap.publish('payment.created', event.body, { messageId: event.id });
    await vi.waitFor(async () => expect(await countOf(key)).toBe(1), {
      timeout: 5_000,
    });
    expect(handle).toHaveBeenCalledTimes(2);
    await drainDeadLetters();
    expect(dead.some((m) => m.properties.messageId === event.id)).toBe(false);
    handle.mockRestore();
  });

  it('FR-015: a busy database does not use up attempts', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const consumer = app.get(PaymentSummaryConsumer);
    const busy = () =>
      Object.assign(new Error('pool exhausted'), { code: 'P2024' });
    const handle = vi.spyOn(
      consumer as unknown as { handle: () => Promise<void> },
      'handle',
    );
    // More failures than the attempts allowed: they must not count.
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1)
      handle.mockRejectedValueOnce(busy());
    const event = validEvent(merchant.id);
    await tap.publish('payment.created', event.body, { messageId: event.id });
    await vi.waitFor(async () => expect(await countOf(key)).toBe(1), {
      timeout: 10_000,
    });
    expect(handle).toHaveBeenCalledTimes(MAX_ATTEMPTS + 3);
    await drainDeadLetters();
    expect(dead.some((m) => m.properties.messageId === event.id)).toBe(false);
    handle.mockRestore();
  });
});
