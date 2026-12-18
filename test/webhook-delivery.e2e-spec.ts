import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { WebhookDispatchConsumer } from '../src/modules/webhooks/infrastructure/webhook-dispatch.consumer.js';
import { createTestApp } from './support/create-test-app.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  confirmWith,
  createdPaymentId,
  paymentAction,
  postPayment,
} from './support/payments.js';
import {
  startWebhookReceiver,
  verify,
  type WebhookReceiver,
} from './support/webhook-receiver.js';

interface Endpoint {
  id: string;
  secret: string;
}

describe('Webhook delivery (e2e, feature 005 US1 and US4)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let prisma: PrismaService;
  let receiver: WebhookReceiver;

  beforeAll(async () => {
    [stack, receiver] = await Promise.all([
      startIsolatedStack('webhook_delivery'),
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
    prisma = app.get(PrismaService);
  }, 180_000);
  afterAll(async () => {
    await app?.close();
    await receiver?.close();
    await stack?.stop();
  });

  const waitFor = (check: () => void | Promise<void>, timeout = 10_000) =>
    vi.waitFor(check, { timeout, interval: 25 });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 800));

  async function register(
    key: string,
    path: string,
    eventTypes?: string[],
  ): Promise<Endpoint> {
    const res = await request(http)
      .post('/v1/webhook-endpoints')
      .set('authorization', bearer(key))
      .send({ url: receiver.url(path), ...(eventTypes ? { eventTypes } : {}) })
      .expect(201);
    return res.body as Endpoint;
  }
  const types = (path: string) =>
    receiver
      .received(path)
      .map((r) => r.headers['payments-event-type'] as string);

  it('delivers a signed payment.created that verifies with the contract, within 5 s (SC-001, SC-002)', async () => {
    const { key } = await onboardMerchant(http);
    const endpoint = await register(key, '/signed');
    const started = Date.now();
    const paymentId = await createdPaymentId(http, key);
    await waitFor(() => expect(receiver.received('/signed')).toHaveLength(1));

    const [hit] = receiver.received('/signed') as [
      ReturnType<WebhookReceiver['received']>[number],
    ];
    expect(hit.at - started).toBeLessThan(5_000);
    const event = JSON.parse(hit.rawBody) as {
      id: string;
      type: string;
      paymentId: string;
    };
    expect(event).toMatchObject({ type: 'payment.created', paymentId });
    expect(hit.headers['payments-event-id']).toBe(event.id);
    expect(hit.headers['payments-event-type']).toBe('payment.created');
    expect(hit.headers['user-agent']).toBe('payments-api-webhooks/1');

    const signature = hit.headers['payments-signature'] as string;
    expect(verify(hit.rawBody, signature, endpoint.secret)).toBe(true);
    // One byte of the body, or the timestamp, changed: the check fails.
    expect(verify(`${hit.rawBody} `, signature, endpoint.secret)).toBe(false);
    const t = Number(/t=(\d+)/.exec(signature)![1]);
    expect(
      verify(
        hit.rawBody,
        signature.replace(`t=${t}`, `t=${t + 1}`),
        endpoint.secret,
      ),
    ).toBe(false);
    expect(verify(hit.rawBody, signature, `${endpoint.secret}x`)).toBe(false);

    const delivery = await prisma.webhookDelivery.findFirstOrThrow({
      where: { endpointId: endpoint.id },
    });
    expect(delivery).toMatchObject({
      status: 'delivered',
      attempts: 1,
      lastStatusCode: 204,
    });
    expect(hit.headers['payments-delivery-id']).toBe(delivery.id);
  });

  it('sends only subscribed types, and everything to *', async () => {
    const { key } = await onboardMerchant(http);
    await register(key, '/captured-only', ['payment.captured']);
    await register(key, '/everything');
    const id = await createdPaymentId(http, key);
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(200);

    await waitFor(() => expect(types('/everything')).toHaveLength(3));
    expect([...types('/everything')].sort()).toEqual([
      'payment.authorized',
      'payment.captured',
      'payment.created',
    ]);
    await waitFor(() =>
      expect(types('/captured-only')).toEqual(['payment.captured']),
    );
    await settle();
    expect(types('/captured-only')).toEqual(['payment.captured']);
  });

  it("sends a merchant's events only to that merchant's endpoints", async () => {
    const a = await onboardMerchant(http);
    const b = await onboardMerchant(http);
    await register(a.key, '/merchant-a');
    await register(b.key, '/merchant-b');
    await postPayment(http, a.key).expect(201);
    await waitFor(() =>
      expect(receiver.received('/merchant-a')).toHaveLength(1),
    );
    await settle();
    expect(receiver.received('/merchant-b')).toEqual([]);
  });

  it('turns the same event dispatched three times into one delivery per endpoint (SC-003)', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const first = await register(key, '/triple-1');
    const second = await register(key, '/triple-2');
    const event = {
      id: randomUUID(),
      type: 'payment.created',
      version: 1,
      occurredAt: new Date().toISOString(),
      merchantId: merchant.id,
      sequence: 1,
      paymentId: randomUUID(),
    };
    const dispatcher = app.get(WebhookDispatchConsumer);
    for (let i = 0; i < 3; i += 1) await dispatcher.process(event);
    await waitFor(() => {
      expect(receiver.received('/triple-1')).toHaveLength(1);
      expect(receiver.received('/triple-2')).toHaveLength(1);
    });
    await settle();
    expect(receiver.received('/triple-1')).toHaveLength(1);
    for (const endpoint of [first, second])
      expect(
        await prisma.webhookDelivery.count({
          where: { endpointId: endpoint.id, eventId: event.id },
        }),
      ).toBe(1);
  });

  async function pendingDelivery(
    endpointId: string,
    merchantId: string,
    nextAttemptAt = new Date(),
  ) {
    return prisma.webhookDelivery.create({
      data: {
        endpointId,
        merchantId,
        eventId: randomUUID(),
        eventType: 'payment.created',
        body: JSON.stringify({ id: 'manual' }),
        status: 'pending',
        nextAttemptAt,
      },
    });
  }

  it('pauses a disabled endpoint: no new deliveries, pending ones wait until it is enabled', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const endpoint = await register(key, '/paused');
    const patch = (status: string) =>
      request(http)
        .patch(`/v1/webhook-endpoints/${endpoint.id}`)
        .set('authorization', bearer(key))
        .send({ status })
        .expect(200);
    await patch('disabled');
    await postPayment(http, key).expect(201);
    const waiting = await pendingDelivery(endpoint.id, merchant.id);
    await settle();
    expect(receiver.received('/paused')).toEqual([]);
    expect(
      await prisma.webhookDelivery.count({
        where: { endpointId: endpoint.id },
      }),
    ).toBe(1);

    await patch('enabled');
    await waitFor(() => expect(receiver.received('/paused')).toHaveLength(1));
    expect(
      receiver.received('/paused')[0]!.headers['payments-delivery-id'],
    ).toBe(waiting.id);
  });

  it('cancels the pending deliveries of a deleted endpoint and sends nothing more', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const endpoint = await register(key, '/deleted');
    const later = await pendingDelivery(
      endpoint.id,
      merchant.id,
      new Date(Date.now() + 3_600_000),
    );
    await request(http)
      .delete(`/v1/webhook-endpoints/${endpoint.id}`)
      .set('authorization', bearer(key))
      .expect(204);
    expect(
      (
        await prisma.webhookDelivery.findUniqueOrThrow({
          where: { id: later.id },
        })
      ).status,
    ).toBe('canceled');
    await postPayment(http, key).expect(201);
    await settle();
    expect(receiver.received('/deleted')).toEqual([]);
  });

  it('sends a dead delivery again after a resend, once the endpoint answers 2xx', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const endpoint = await register(key, '/resend');
    const dead = await prisma.webhookDelivery.create({
      data: {
        endpointId: endpoint.id,
        merchantId: merchant.id,
        eventId: randomUUID(),
        eventType: 'payment.created',
        body: '{"id":"resend"}',
        status: 'dead',
        attempts: 10,
        lastStatusCode: 500,
      },
    });
    await settle();
    expect(receiver.received('/resend')).toEqual([]);
    await request(http)
      .post(`/v1/webhook-deliveries/${dead.id}/retry`)
      .set('authorization', bearer(key))
      .expect(202);
    await waitFor(() => expect(receiver.received('/resend')).toHaveLength(1));
    await waitFor(async () =>
      expect(
        await prisma.webhookDelivery.findUniqueOrThrow({
          where: { id: dead.id },
        }),
      ).toMatchObject({
        status: 'delivered',
        attempts: 1,
      }),
    );
  });

  it('signs the next attempt with a rotated secret', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const endpoint = await register(key, '/rotated');
    const delivery = await pendingDelivery(
      endpoint.id,
      merchant.id,
      new Date(Date.now() + 3_600_000),
    );
    const rotated = (
      await request(http)
        .post(`/v1/webhook-endpoints/${endpoint.id}/rotate-secret`)
        .set('authorization', bearer(key))
        .expect(200)
    ).body as Endpoint;
    await prisma.webhookDelivery.update({
      where: { id: delivery.id },
      data: { nextAttemptAt: new Date() },
    });
    await waitFor(() => expect(receiver.received('/rotated')).toHaveLength(1));
    const [hit] = receiver.received('/rotated');
    const signature = hit!.headers['payments-signature'] as string;
    expect(verify(hit!.rawBody, signature, rotated.secret)).toBe(true);
    expect(verify(hit!.rawBody, signature, endpoint.secret)).toBe(false);
  });
});
