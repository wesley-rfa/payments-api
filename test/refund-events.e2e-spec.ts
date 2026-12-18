import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Server } from 'node:http';
import request from 'supertest';
import { createTestApp } from './support/create-test-app.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  capturedPaymentId,
  PAYMENT_BODY,
  postRefund,
} from './support/payments.js';
import {
  startWebhookReceiver,
  verify,
  type WebhookReceiver,
} from './support/webhook-receiver.js';

describe('Refund events (e2e, User Story 6)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let receiver: WebhookReceiver;

  beforeAll(async () => {
    [stack, receiver] = await Promise.all([
      startIsolatedStack('refund_events'),
      startWebhookReceiver(),
    ]);
    app = await createTestApp(
      stack.env({
        WEBHOOK_WORKER_ENABLED: 'true',
        WEBHOOK_ALLOW_HTTP: 'true',
        WEBHOOK_ALLOWED_PRIVATE_HOSTS: '127.0.0.1',
        WEBHOOK_POLL_INTERVAL_MS: '50',
        FAKE_PROVIDER_LATENCY_MS: '10',
      }),
    );
    http = app.getHttpServer();
  }, 180_000);
  afterAll(async () => {
    await app?.close();
    await receiver?.close();
    await stack?.stop();
  });

  const waitFor = (check: () => void | Promise<void>, timeout = 10_000) =>
    vi.waitFor(check, { timeout, interval: 25 });

  it('delivers signed refund events and shows the refunded amount in the summary (SC-007)', async () => {
    const { key } = await onboardMerchant(http);
    const endpoint = (
      await request(http)
        .post('/v1/webhook-endpoints')
        .set('authorization', bearer(key))
        .send({
          url: receiver.url('/refunds'),
          eventTypes: [
            'refund.created',
            'refund.succeeded',
            'payment.refunded',
          ],
        })
        .expect(201)
    ).body as { id: string; secret: string };

    const paymentId = await capturedPaymentId(http, key, 'pm_test_success', {
      ...PAYMENT_BODY,
      amount: 1_000,
    });
    const partial = await postRefund(http, key, paymentId, { amount: 400 });
    const rest = await postRefund(http, key, paymentId);
    expect([partial.status, rest.status]).toEqual([201, 201]);

    await waitFor(() => expect(receiver.received('/refunds')).toHaveLength(6));
    const events = receiver.received('/refunds').map((hit) => {
      expect(
        verify(
          hit.rawBody,
          hit.headers['payments-signature'] as string,
          endpoint.secret,
        ),
      ).toBe(true);
      return JSON.parse(hit.rawBody) as {
        type: string;
        refundId?: string;
        paymentId: string;
        data: Record<string, Record<string, unknown>>;
      };
    });
    const ofRefund = (id: string) =>
      events
        .filter((e) => e.refundId === id)
        .map((e) => e.type)
        .sort();
    expect(ofRefund(partial.body.id)).toEqual([
      'refund.created',
      'refund.succeeded',
    ]);
    expect(ofRefund(rest.body.id)).toEqual([
      'refund.created',
      'refund.succeeded',
    ]);
    const refunded = events
      .filter((e) => e.type === 'payment.refunded')
      .map((e) => e.data.payment)
      .sort((a, b) => Number(a.refundedAmount) - Number(b.refundedAmount));
    expect(refunded).toEqual([
      expect.objectContaining({
        id: paymentId,
        status: 'captured',
        refundedAmount: 400,
      }),
      expect.objectContaining({
        id: paymentId,
        status: 'refunded',
        refundedAmount: 1_000,
      }),
    ]);
    expect(events.some((e) => e.type === 'payment.captured')).toBe(false);

    await waitFor(async () => {
      const summary = await request(http)
        .get('/v1/payment-summary')
        .set('authorization', bearer(key));
      expect(summary.body.data).toEqual([
        {
          currency: 'BRL',
          status: 'refunded',
          count: 1,
          amount: 1_000,
          refundedAmount: 1_000,
        },
      ]);
    });
  });
});
