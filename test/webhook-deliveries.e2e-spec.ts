import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';

describe('Webhook deliveries API (e2e, feature 005 US3)', () => {
  let app: NestExpressApplication;
  let http: Server;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  const as = (key: string, idempotencyKey?: string) => {
    const auth = <T extends request.Test>(req: T) => {
      req.set('authorization', bearer(key));
      if (idempotencyKey) req.set('idempotency-key', idempotencyKey);
      return req;
    };
    return {
      list: (endpointId: string, query = '') =>
        auth(
          request(http).get(
            `/v1/webhook-endpoints/${endpointId}/deliveries${query}`,
          ),
        ),
      get: (id: string) =>
        auth(request(http).get(`/v1/webhook-deliveries/${id}`)),
      retry: (id: string) =>
        auth(request(http).post(`/v1/webhook-deliveries/${id}/retry`)),
      deleteEndpoint: (id: string) =>
        auth(request(http).delete(`/v1/webhook-endpoints/${id}`)),
    };
  };

  async function merchantWithEndpoint() {
    const merchant = await onboardMerchant(http);
    const endpoint = (
      await request(http)
        .post('/v1/webhook-endpoints')
        .set('authorization', bearer(merchant.key))
        .send({ url: 'https://shop.example/hooks' })
        .expect(201)
    ).body as { id: string };
    const delivery = (status: string, extra: object = {}) =>
      prisma.webhookDelivery.create({
        data: {
          endpointId: endpoint.id,
          merchantId: merchant.merchant.id,
          eventId: randomUUID(),
          eventType: 'payment.created',
          body: '{}',
          status,
          attempts: status === 'pending' ? 1 : 10,
          lastStatusCode: 500,
          // Pending rows wait an hour: no worker runs here, but keep them clearly not due.
          nextAttemptAt: new Date(Date.now() + 3_600_000),
          ...(status === 'delivered' ? { deliveredAt: new Date() } : {}),
          ...extra,
        },
      });
    return { ...merchant, endpoint, delivery };
  }

  it('lists an endpoint deliveries newest first with cursor pagination, without bodies', async () => {
    const { key, endpoint, delivery } = await merchantWithEndpoint();
    const ids = [];
    for (const status of ['delivered', 'dead', 'pending'])
      ids.push((await delivery(status)).id);
    const first = (await as(key).list(endpoint.id, '?limit=2').expect(200))
      .body;
    expect(first.data.map((d: { id: string }) => d.id)).toEqual([
      ids[2],
      ids[1],
    ]);
    expect(first.data[0]).not.toHaveProperty('body');
    expect(first.data[0].nextAttemptAt).not.toBeNull();
    expect(first.data[1].nextAttemptAt).toBeNull();
    const second = (
      await as(key)
        .list(endpoint.id, `?limit=2&cursor=${first.nextCursor}`)
        .expect(200)
    ).body;
    expect(second.data.map((d: { id: string }) => d.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
    expect((await as(key).get(ids[1]!).expect(200)).body).toMatchObject({
      status: 'dead',
      attempts: 10,
    });
  });

  it.each(['dead', 'delivered'])(
    'resends a %s delivery: pending, attempts from zero, due now',
    async (status) => {
      const { key, delivery } = await merchantWithEndpoint();
      const { id } = await delivery(status);
      const before = Date.now();
      const res = await as(key).retry(id).expect(202);
      expect(res.body).toMatchObject({
        id,
        status: 'pending',
        attempts: 0,
        deliveredAt: null,
      });
      expect(
        new Date(res.body.nextAttemptAt as string).getTime(),
      ).toBeLessThanOrEqual(Date.now());
      expect(
        new Date(res.body.nextAttemptAt as string).getTime(),
      ).toBeGreaterThanOrEqual(before - 1_000);
      const row = await prisma.webhookDelivery.findUniqueOrThrow({
        where: { id },
      });
      expect(row).toMatchObject({
        status: 'pending',
        attempts: 0,
        lockedUntil: null,
        leaseToken: null,
      });
    },
  );

  it('refuses to resend a pending delivery with 409 and changes nothing', async () => {
    const { key, delivery } = await merchantWithEndpoint();
    const { id } = await delivery('pending');
    const res = await as(key).retry(id).expect(409);
    expect(res.body.code).toBe('WEBHOOK_DELIVERY_NOT_RETRYABLE');
    expect(
      (await prisma.webhookDelivery.findUniqueOrThrow({ where: { id } }))
        .attempts,
    ).toBe(1);
  });

  it('replays a keyed resend instead of resending again', async () => {
    const { key, delivery } = await merchantWithEndpoint();
    const { id } = await delivery('dead');
    const idempotencyKey = randomUUID();
    await as(key, idempotencyKey).retry(id).expect(202);
    await prisma.webhookDelivery.update({
      where: { id },
      data: { status: 'dead', attempts: 10 },
    });
    const replay = await as(key, idempotencyKey).retry(id).expect(202);
    expect(replay.body.attempts).toBe(0);
    expect(
      (await prisma.webhookDelivery.findUniqueOrThrow({ where: { id } }))
        .status,
    ).toBe('dead');
  });

  it("answers 404 for another merchant's deliveries (SC-006)", async () => {
    const owner = await merchantWithEndpoint();
    const other = await onboardMerchant(http);
    const { id } = await owner.delivery('dead');
    await as(other.key).get(id).expect(404);
    await as(other.key).retry(id).expect(404);
    await as(other.key).list(owner.endpoint.id).expect(404);
    expect(
      (await prisma.webhookDelivery.findUniqueOrThrow({ where: { id } }))
        .status,
    ).toBe('dead');
  });

  it('answers 404 for the deliveries of a deleted endpoint', async () => {
    const { key, endpoint, delivery } = await merchantWithEndpoint();
    const dead = await delivery('dead');
    const pending = await delivery('pending');
    await as(key).deleteEndpoint(endpoint.id).expect(204);
    await as(key).list(endpoint.id).expect(404);
    for (const id of [dead.id, pending.id]) {
      await as(key).get(id).expect(404);
      await as(key).retry(id).expect(404);
    }
    expect(
      (
        await prisma.webhookDelivery.findUniqueOrThrow({
          where: { id: dead.id },
        })
      ).status,
    ).toBe('dead');
  });

  it('answers 404 for an unknown delivery and 400 for a malformed id', async () => {
    const { key } = await onboardMerchant(http);
    await as(key).get(randomUUID()).expect(404);
    await as(key).retry('not-a-uuid').expect(400);
  });
});
