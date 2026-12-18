import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { PaymentSummaryConsumer } from '../src/modules/payment-summary/payment-summary.consumer.js';
import type { EventEnvelope } from '../src/shared/events/event-envelope.js';
import { createTestApp } from './support/create-test-app.js';
import { type EventTap, openEventTap } from './support/event-tap.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import { confirmWith, paymentAction, postPayment } from './support/payments.js';

interface Row {
  currency: string;
  status: string;
  count: number;
  amount: number;
  refundedAmount: number;
}

describe('Payment summary (e2e, feature 004)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let tap: EventTap;

  beforeAll(async () => {
    stack = await startIsolatedStack('summary');
    app = await createTestApp(stack.env());
    http = app.getHttpServer();
    tap = await openEventTap(stack.rabbitmqUrl);
  }, 180_000);
  afterAll(async () => {
    await tap?.close();
    await app?.close();
    await stack?.stop();
  });

  const summaryOf = async (key: string): Promise<Row[]> => {
    const res = await request(http)
      .get('/v1/payment-summary')
      .set('authorization', bearer(key));
    expect(res.status).toBe(200);
    return (res.body as { data: Row[] }).data;
  };
  const settlesTo = (key: string, expected: Row[]) =>
    vi.waitFor(async () => expect(await summaryOf(key)).toEqual(expected), {
      timeout: 5_000,
      interval: 50,
    });
  const pay = async (key: string, amount: number, currency: string) => {
    const res = await postPayment(http, key, { amount, currency });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  };
  const row = (
    currency: string,
    status: string,
    count: number,
    amount: number,
    refundedAmount = 0,
  ): Row => ({
    currency,
    status,
    count,
    amount,
    refundedAmount,
  });

  it('counts payments and sums amounts by currency and status', async () => {
    const { key } = await onboardMerchant(http);
    await pay(key, 1_000, 'BRL');
    await pay(key, 1_500, 'BRL');
    const authorized = await pay(key, 2_000, 'BRL');
    expect(
      (await confirmWith(http, key, authorized, 'pm_test_success')).status,
    ).toBe(200);
    const captured = await pay(key, 500, 'USD');
    expect(
      (await confirmWith(http, key, captured, 'pm_test_success')).status,
    ).toBe(200);
    expect((await paymentAction(http, key, captured, 'capture')).status).toBe(
      200,
    );
    const failed = await pay(key, 300, 'EUR');
    expect(
      (await confirmWith(http, key, failed, 'pm_test_declined')).status,
    ).toBe(200);
    const canceled = await pay(key, 700, 'BRL');
    expect((await paymentAction(http, key, canceled, 'cancel')).status).toBe(
      200,
    );

    await settlesTo(key, [
      row('BRL', 'authorized', 1, 2_000),
      row('BRL', 'canceled', 1, 700),
      row('BRL', 'pending', 2, 2_500),
      row('EUR', 'failed', 1, 300),
      row('USD', 'captured', 1, 500),
    ]);
  });

  it('moves a captured payment out of authorized', async () => {
    const { key } = await onboardMerchant(http);
    const id = await pay(key, 900, 'USD');
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    await settlesTo(key, [row('USD', 'authorized', 1, 900)]);
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(200);
    await settlesTo(key, [row('USD', 'captured', 1, 900)]);
  });

  it('is empty for a merchant without payments', async () => {
    const { key } = await onboardMerchant(http);
    expect(await summaryOf(key)).toEqual([]);
  });

  it('SC-008: each merchant sees only their own figures', async () => {
    const a = await onboardMerchant(http);
    const b = await onboardMerchant(http);
    await pay(a.key, 111, 'EUR');
    await pay(b.key, 222, 'EUR');
    await pay(b.key, 333, 'EUR');
    await settlesTo(a.key, [row('EUR', 'pending', 1, 111)]);
    await settlesTo(b.key, [row('EUR', 'pending', 2, 555)]);
  });

  it('SC-005: delivering every event three more times changes nothing', async () => {
    // The sequence guard alone would hide extra copies, so also prove the
    // inbox: the effect runs once per event id.
    const handle = vi.spyOn(
      app.get(PaymentSummaryConsumer) as unknown as {
        handle: (event: EventEnvelope) => Promise<void>;
      },
      'handle',
    );
    onTestFinished(() => handle.mockRestore());
    const { key } = await onboardMerchant(http);
    const id = await pay(key, 1_234, 'BRL');
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(200);
    await vi.waitFor(() => expect(tap.forPayment(id)).toHaveLength(3));
    await settlesTo(key, [row('BRL', 'captured', 1, 1_234)]);

    for (let copy = 0; copy < 3; copy += 1) {
      for (const message of tap.forPayment(id).slice(0, 3)) {
        await tap.publish(message.routingKey, message.body, {
          messageId: message.properties.messageId,
          type: message.properties.type,
        });
      }
    }
    // A later event of the same merchant is counted after the copies.
    await pay(key, 1, 'USD');
    await settlesTo(key, [
      row('BRL', 'captured', 1, 1_234),
      row('USD', 'pending', 1, 1),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await summaryOf(key)).toEqual([
      row('BRL', 'captured', 1, 1_234),
      row('USD', 'pending', 1, 1),
    ]);
    const handled = handle.mock.calls
      .map(([event]) => event)
      .filter((event) => event.paymentId === id)
      .map((event) => event.id);
    expect(handled).toHaveLength(3);
    expect(new Set(handled).size).toBe(3);
  });

  /** A payment event as the relay would publish it, for a payment only the summary sees. */
  const syntheticEvent = (
    merchantId: string,
    paymentId: string,
    sequence: number,
    status: string,
    previousStatus: string | null,
  ): EventEnvelope => ({
    id: randomUUID(),
    type: `payment.${sequence === 1 ? 'created' : status}`,
    version: 1,
    occurredAt: new Date().toISOString(),
    merchantId,
    sequence,
    paymentId,
    previousStatus,
    data: {
      payment: { id: paymentId, amount: 4_000, currency: 'USD', status },
    },
  });

  it('SC-009: events in reverse order give the right summary, never a negative figure', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const paymentId = randomUUID();
    const events = [
      syntheticEvent(merchant.id, paymentId, 1, 'pending', null),
      syntheticEvent(merchant.id, paymentId, 2, 'authorized', 'pending'),
      syntheticEvent(merchant.id, paymentId, 3, 'captured', 'authorized'),
    ];
    for (const event of [...events].reverse()) {
      await tap.publish(event.type, event, {
        messageId: event.id,
        type: event.type,
      });
    }
    await settlesTo(key, [row('USD', 'captured', 1, 4_000)]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const rows = await summaryOf(key);
    expect(rows).toEqual([row('USD', 'captured', 1, 4_000)]);
    expect(rows.every((r) => r.count >= 0 && r.amount >= 0)).toBe(true);
  });

  it('counts a payment whose created event was never seen in its current status', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const event = syntheticEvent(
      merchant.id,
      randomUUID(),
      2,
      'authorized',
      'pending',
    );
    await tap.publish(event.type, event, {
      messageId: event.id,
      type: event.type,
    });
    await settlesTo(key, [row('USD', 'authorized', 1, 4_000)]);
  });

  it('two copies of an event handled at the same moment apply once', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const event = syntheticEvent(merchant.id, randomUUID(), 1, 'pending', null);
    const consumer = app.get(PaymentSummaryConsumer);
    const results = await Promise.all([
      consumer.process(event),
      consumer.process(event),
    ]);
    expect([...results].sort()).toEqual(['duplicate', 'processed']);
    await settlesTo(key, [row('USD', 'pending', 1, 4_000)]);
  });
});
