import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import {
  type ClaimedDelivery,
  WebhookDeliveryRepository,
  WebhookEndpointRepository,
} from '../src/modules/webhooks/domain/ports.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

// Other test files leave pending deliveries in the shared database: every
// assertion here looks only at this test's own endpoints.
describe('Webhook delivery repository (e2e, feature 005 research R4)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let endpoints: WebhookEndpointRepository;
  let deliveries: WebhookDeliveryRepository;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    endpoints = app.get(WebhookEndpointRepository);
    deliveries = app.get(WebhookDeliveryRepository);
  });
  afterAll(() => app.close());

  const claim = (maxInFlightPerEndpoint = 10) =>
    deliveries.claim({ limit: 1_000, leaseMs: 30_000, maxInFlightPerEndpoint });
  const ofEndpoint = (claimed: ClaimedDelivery[], endpointId: string) =>
    claimed.filter((d) => d.endpointId === endpointId);

  async function endpointWith(due: number, fields: { notDue?: number } = {}) {
    const merchantId = (
      await prisma.merchant.create({
        data: { name: 'Claim', email: uniqueEmail('claim') },
      })
    ).id;
    const endpoint = (await endpoints.create(
      merchantId,
      { url: 'https://shop.example/hooks', eventTypes: ['*'] },
      10,
      (id) => `v1.test.${id}.x`,
    ))!;
    const row = (nextAttemptAt: Date) => ({
      endpointId: endpoint.id,
      merchantId,
      eventId: randomUUID(),
      eventType: 'payment.created',
      body: '{"id":"x"}',
      status: 'pending',
      nextAttemptAt,
    });
    await prisma.webhookDelivery.createMany({
      data: [
        ...Array.from({ length: due }, (_, i) =>
          row(new Date(Date.now() - 60_000 + i)),
        ),
        ...Array.from({ length: fields.notDue ?? 0 }, () =>
          row(new Date(Date.now() + 3_600_000)),
        ),
      ],
    });
    return { merchantId, endpoint };
  }

  it('claims due deliveries with the endpoint URL and secret, and leases them', async () => {
    const { endpoint } = await endpointWith(2, { notDue: 1 });
    const mine = ofEndpoint(await claim(), endpoint.id);
    expect(mine).toHaveLength(2);
    expect(mine[0]).toMatchObject({
      url: 'https://shop.example/hooks',
      secretCiphertext: `v1.test.${endpoint.id}.x`,
      attempts: 0,
    });
    expect(new Set(mine.map((d) => d.leaseToken)).size).toBe(2);
    expect(ofEndpoint(await claim(), endpoint.id)).toEqual([]);
  });

  it('gives each due delivery to one of two concurrent claimers', async () => {
    const { endpoint } = await endpointWith(8);
    const [a, b] = await Promise.all([claim(), claim()]);
    const ids = [
      ...ofEndpoint(a, endpoint.id),
      ...ofEndpoint(b, endpoint.id),
    ].map((d) => d.id);
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
  });

  it('keeps at most N deliveries of one endpoint in flight, across claimers', async () => {
    const { endpoint } = await endpointWith(5);
    const [a, b] = await Promise.all([claim(2), claim(2)]);
    const first = [
      ...ofEndpoint(a, endpoint.id),
      ...ofEndpoint(b, endpoint.id),
    ];
    expect(first).toHaveLength(2);
    expect(ofEndpoint(await claim(2), endpoint.id)).toEqual([]);

    await deliveries.recordAttempt(first[0]!.id, first[0]!.leaseToken, {
      at: new Date(),
      statusCode: 200,
      error: null,
      next: { status: 'delivered' },
    });
    expect(ofEndpoint(await claim(2), endpoint.id)).toHaveLength(1);
  });

  it('skips disabled endpoints until they are enabled again', async () => {
    const { merchantId, endpoint } = await endpointWith(1);
    await endpoints.update(merchantId, endpoint.id, { status: 'disabled' });
    expect(ofEndpoint(await claim(), endpoint.id)).toEqual([]);
    await endpoints.update(merchantId, endpoint.id, { status: 'enabled' });
    expect(ofEndpoint(await claim(), endpoint.id)).toHaveLength(1);
  });

  it('records success, a retry and death', async () => {
    const { endpoint } = await endpointWith(3);
    const [ok, retry, dead] = ofEndpoint(await claim(), endpoint.id) as [
      ClaimedDelivery,
      ClaimedDelivery,
      ClaimedDelivery,
    ];
    const at = new Date();
    expect(
      await deliveries.recordAttempt(ok.id, ok.leaseToken, {
        at,
        statusCode: 204,
        error: null,
        next: { status: 'delivered' },
      }),
    ).toBe(true);
    await deliveries.recordAttempt(retry.id, retry.leaseToken, {
      at,
      statusCode: 500,
      error: null,
      next: { status: 'pending', retryInMs: 60_000 },
    });
    await deliveries.recordAttempt(dead.id, dead.leaseToken, {
      at,
      statusCode: null,
      error: 'timeout after 5000 ms',
      next: { status: 'dead' },
    });
    const rows = new Map(
      (
        await prisma.webhookDelivery.findMany({
          where: { endpointId: endpoint.id },
        })
      ).map((d) => [d.id, d]),
    );
    expect(rows.get(ok.id)).toMatchObject({
      status: 'delivered',
      attempts: 1,
      lastStatusCode: 204,
      deliveredAt: at,
      lockedUntil: null,
      leaseToken: null,
    });
    expect(rows.get(retry.id)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastStatusCode: 500,
    });
    expect(rows.get(retry.id)!.nextAttemptAt.getTime()).toBe(
      at.getTime() + 60_000,
    );
    expect(rows.get(dead.id)).toMatchObject({
      status: 'dead',
      attempts: 1,
      lastError: 'timeout after 5000 ms',
      deliveredAt: null,
    });
    expect(ofEndpoint(await claim(), endpoint.id)).toEqual([]);
  });

  it('ignores a late result from an expired lease, and keeps a canceled delivery canceled', async () => {
    const { merchantId, endpoint } = await endpointWith(1);
    const [old] = ofEndpoint(await claim(), endpoint.id) as [ClaimedDelivery];
    await prisma.webhookDelivery.update({
      where: { id: old.id },
      data: { lockedUntil: new Date(Date.now() - 1_000) },
    });
    const [fresh] = ofEndpoint(await claim(), endpoint.id) as [ClaimedDelivery];
    expect(fresh.id).toBe(old.id);
    const result = {
      at: new Date(),
      statusCode: 200,
      error: null,
      next: { status: 'delivered' as const },
    };
    expect(await deliveries.recordAttempt(old.id, old.leaseToken, result)).toBe(
      false,
    );
    expect(
      (
        await prisma.webhookDelivery.findUniqueOrThrow({
          where: { id: old.id },
        })
      ).attempts,
    ).toBe(0);

    await endpoints.delete(merchantId, endpoint.id);
    expect(
      await deliveries.recordAttempt(fresh.id, fresh.leaseToken, result),
    ).toBe(false);
    expect(
      (
        await prisma.webhookDelivery.findUniqueOrThrow({
          where: { id: old.id },
        })
      ).status,
    ).toBe('canceled');
  });
});
