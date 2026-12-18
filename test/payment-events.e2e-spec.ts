import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { replayStatus } from '../src/modules/payments/domain/payment-state-machine.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  confirmWith,
  createdPaymentId,
  paymentAction,
} from './support/payments.js';

/** A payment's history (User Story 5). */
describe('Payment history (e2e, User Story 5)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;
  let merchantId: string;

  beforeAll(async () => {
    app = await createTestApp({ FAKE_PROVIDER_LATENCY_MS: '10' });
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    const merchant = await onboardMerchant(http);
    key = merchant.key;
    merchantId = merchant.merchant.id;
  });
  afterAll(() => app.close());

  const eventsOf = (id: string, query = '') =>
    request(http)
      .get(`/v1/payments/${id}/events${query}`)
      .set('authorization', bearer(key));

  it('lists created → authorized → captured, oldest first', async () => {
    const id = await createdPaymentId(http, key);
    await confirmWith(http, key, id, 'pm_test_success');
    await paymentAction(http, key, id, 'capture');
    const res = await eventsOf(id);
    expect(res.status).toBe(200);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.data).toEqual([
      {
        id: expect.any(String),
        type: 'created',
        fromStatus: null,
        toStatus: 'pending',
        failureCode: null,
        refundId: null,
        amount: null,
        occurredAt: expect.any(String),
      },
      expect.objectContaining({
        type: 'authorized',
        fromStatus: 'pending',
        toStatus: 'authorized',
      }),
      expect.objectContaining({
        type: 'captured',
        fromStatus: 'authorized',
        toStatus: 'captured',
      }),
    ]);
    const times = res.body.data.map((e: { occurredAt: string }) =>
      Date.parse(e.occurredAt),
    );
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('records the failure code on a failed entry', async () => {
    const id = await createdPaymentId(http, key);
    await confirmWith(http, key, id, 'pm_test_insufficient_funds');
    const res = await eventsOf(id);
    expect(res.body.data.at(-1)).toMatchObject({
      type: 'failed',
      toStatus: 'failed',
      failureCode: 'insufficient_funds',
    });
  });

  it('pages with a cursor', async () => {
    const id = await createdPaymentId(http, key);
    await confirmWith(http, key, id, 'pm_test_success');
    await paymentAction(http, key, id, 'cancel');
    const first = await eventsOf(id, '?limit=2');
    expect(first.body.data.map((e: { type: string }) => e.type)).toEqual([
      'created',
      'authorized',
    ]);
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await eventsOf(
      id,
      `?limit=2&cursor=${first.body.nextCursor}`,
    );
    expect(second.body.data.map((e: { type: string }) => e.type)).toEqual([
      'canceled',
    ]);
    expect(second.body.nextCursor).toBeNull();
  });

  it('adds nothing for rejected transitions or provider outages', async () => {
    const id = await createdPaymentId(http, key);
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(409);
    expect(
      (await confirmWith(http, key, id, 'pm_test_provider_unavailable')).status,
    ).toBe(503);
    expect((await eventsOf(id)).body.data).toHaveLength(1);
  });

  it('answers 404 for an unknown payment and 400 for a bad cursor', async () => {
    expect((await eventsOf(randomUUID())).status).toBe(404);
    const id = await createdPaymentId(http, key);
    expect((await eventsOf(id, '?cursor=not-a-cursor')).status).toBe(400);
  });

  it('replaying each history reproduces the payment status (SC-004)', async () => {
    const payments = await prisma.payment.findMany({
      where: { merchantId },
      include: { events: { orderBy: { id: 'asc' } } },
    });
    expect(payments.length).toBeGreaterThanOrEqual(5);
    for (const payment of payments) {
      expect(replayStatus(payment.events), payment.id).toBe(payment.status);
    }
  });
});
