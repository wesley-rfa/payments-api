import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { FinishRefund } from '../src/modules/payments/application/finish-refund.js';
import { toRefund } from '../src/modules/payments/infrastructure/prisma-refund.repository.js';
import {
  replayRefundedAmount,
  replayStatus,
} from '../src/modules/payments/domain/payment-state-machine.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  capturedPaymentId,
  confirmWith,
  createdPaymentId,
  paymentAction,
  postRefund,
} from './support/payments.js';

/** PAYMENT_BODY is 1050 BRL. */
const AMOUNT = 1050;

describe('Refunds (e2e, User Story 1)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp({ FAKE_PROVIDER_LATENCY_MS: '10' });
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    key = (await onboardMerchant(http)).key;
  });
  afterAll(() => app.close());

  const captured = () => capturedPaymentId(http, key);
  const getPayment = (id: string) =>
    request(http).get(`/v1/payments/${id}`).set('authorization', bearer(key));

  it('refunds part of a payment, then the rest (201)', async () => {
    const id = await captured();
    const first = await postRefund(http, key, id, {
      amount: 400,
      reason: 'requested_by_customer',
    });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      paymentId: id,
      amount: 400,
      currency: 'BRL',
      status: 'succeeded',
      reason: 'requested_by_customer',
      failureCode: null,
      createdAt: expect.any(String),
      succeededAt: expect.any(String),
      failedAt: null,
    });
    expect((await getPayment(id)).body).toMatchObject({
      status: 'captured',
      refundedAmount: 400,
      refundedAt: null,
    });

    const rest = await postRefund(http, key, id, { amount: AMOUNT - 400 });
    expect(rest.status).toBe(201);
    expect((await getPayment(id)).body).toMatchObject({
      status: 'refunded',
      refundedAmount: AMOUNT,
      refundedAt: expect.any(String),
    });
  });

  it('refunds everything left when the amount, or the body, is omitted', async () => {
    const id = await captured();
    await postRefund(http, key, id, { amount: 50 });
    const res = await postRefund(http, key, id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ amount: AMOUNT - 50, reason: null });
    expect((await getPayment(id)).body.status).toBe('refunded');
  });

  it('refuses more than the refundable amount, naming it (409)', async () => {
    const id = await captured();
    await postRefund(http, key, id, { amount: 1000 });
    const res = await postRefund(http, key, id, { amount: 51 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'REFUND_EXCEEDS_REFUNDABLE',
      details: { refundableAmount: 50 },
    });
    expect(res.body.detail).toContain('50');
    const pt = await postRefund(http, key, id, { amount: 51 }).set(
      'accept-language',
      'pt-BR',
    );
    expect(pt.body.title).not.toBe(res.body.title);
    expect((await getPayment(id)).body.refundedAmount).toBe(1000);
  });

  it.each(['pending', 'authorized', 'failed', 'canceled', 'refunded'])(
    'refuses a %s payment (409 PAYMENT_INVALID_TRANSITION)',
    async (status) => {
      let id: string;
      if (status === 'refunded') {
        id = await captured();
        await postRefund(http, key, id);
      } else {
        id = await createdPaymentId(http, key);
        if (status === 'authorized')
          await confirmWith(http, key, id, 'pm_test_success');
        if (status === 'failed')
          await confirmWith(http, key, id, 'pm_test_declined');
        if (status === 'canceled') await paymentAction(http, key, id, 'cancel');
      }
      const res = await postRefund(http, key, id, { amount: 1 });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        code: 'PAYMENT_INVALID_TRANSITION',
        details: { currentStatus: status, action: 'refund' },
      });
    },
  );

  it.each([
    ['a zero amount', { amount: 0 }],
    ['a fractional amount', { amount: 1.5 }],
    ['an amount as text', { amount: '100' }],
    ['an unknown reason', { reason: 'changed_mind' }],
    ['an unknown field', { amount: 1, note: 'x' }],
  ])('rejects %s (400)', async (_, body) => {
    const id = await captured();
    const res = await postRefund(http, key, id, body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
  });

  it('does not find unknown payments or another merchant’s (404, SC-006)', async () => {
    const id = await captured();
    const other = (await onboardMerchant(http)).key;
    for (const [apiKey, paymentId] of [
      [other, id],
      [key, randomUUID()],
    ]) {
      const res = await postRefund(http, apiKey, paymentId, { amount: 1 });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('RESOURCE_NOT_FOUND');
    }
    expect(await prisma.refund.count({ where: { paymentId: id } })).toBe(0);
  });

  it('refunds and reads the payment in under 1 second (SC-003)', async () => {
    const id = await captured();
    const started = performance.now();
    expect((await postRefund(http, key, id)).status).toBe(201);
    expect((await getPayment(id)).body.status).toBe('refunded');
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('replays every history to its status and refunded amount (SC-004)', async () => {
    const id = await captured();
    await postRefund(http, key, id, { amount: 300 });
    await postRefund(http, key, id, { amount: 300 });
    await postRefund(http, key, id);
    const history = await prisma.paymentEvent.findMany({
      where: { paymentId: id },
      orderBy: { sequence: 'asc' },
    });
    const events = history.map((e) => ({
      ...e,
      amount: e.amount === null ? null : Number(e.amount),
    }));
    const payment = (await getPayment(id)).body;
    expect(replayStatus(events)).toBe(payment.status);
    expect(replayRefundedAmount(events)).toBe(payment.refundedAmount);
    const res = await request(http)
      .get(`/v1/payments/${id}/events`)
      .set('authorization', bearer(key));
    expect(res.body.data.slice(-3)).toEqual([
      expect.objectContaining({
        type: 'refunded',
        toStatus: 'captured',
        amount: 300,
      }),
      expect.objectContaining({
        type: 'refunded',
        toStatus: 'captured',
        amount: 300,
      }),
      expect.objectContaining({
        type: 'refunded',
        toStatus: 'refunded',
        amount: AMOUNT - 600,
        refundId: expect.any(String),
      }),
    ]);
  });
});

describe('Refund retries never refund twice (e2e, User Story 3)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp({
      FAKE_PROVIDER_LATENCY_MS: '10',
      PROVIDER_TIMEOUT_MS: '300',
    });
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    key = (await onboardMerchant(http)).key;
  });
  afterAll(() => app.close());

  const providerRefunds = (paymentId: string) =>
    prisma.fakeProviderOperation.count({
      where: { paymentReference: paymentId, operation: 'refund' },
    });

  it('replays one key 10 times in a row and 10 times at once: one refund (SC-005)', async () => {
    const id = await capturedPaymentId(http, key);
    const sequentialKey = randomUUID();
    const first = await postRefund(
      http,
      key,
      id,
      { amount: 100 },
      sequentialKey,
    );
    for (let i = 0; i < 9; i += 1) {
      const again = await postRefund(
        http,
        key,
        id,
        { amount: 100 },
        sequentialKey,
      );
      expect(again.status).toBe(201);
      expect(again.body).toEqual(first.body);
    }
    const concurrentKey = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 10 }, () =>
        postRefund(http, key, id, { amount: 200 }, concurrentKey),
      ),
    );
    expect(new Set(answers.map((res) => res.status))).toEqual(new Set([201]));
    expect(new Set(answers.map((res) => res.body.id)).size).toBe(1);
    expect(await prisma.refund.count({ where: { paymentId: id } })).toBe(2);
    expect(await providerRefunds(id)).toBe(2);
    expect(
      (await prisma.payment.findUniqueOrThrow({ where: { id } }))
        .refundedAmount,
    ).toBe(300n);
  });

  it('refuses a key reused with another amount or on another payment (422)', async () => {
    const id = await capturedPaymentId(http, key);
    const otherId = await capturedPaymentId(http, key);
    const idempotencyKey = randomUUID();
    await postRefund(http, key, id, { amount: 100 }, idempotencyKey);
    for (const [paymentId, body] of [
      [id, { amount: 101 }],
      [otherId, { amount: 100 }],
    ] as const) {
      const res = await postRefund(http, key, paymentId, body, idempotencyKey);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    }
    expect(await prisma.refund.count({ where: { paymentId: otherId } })).toBe(
      0,
    );
  });

  it('keeps one refund per key even after the idempotency record is gone', async () => {
    const id = await capturedPaymentId(http, key);
    const idempotencyKey = randomUUID();
    const first = await postRefund(
      http,
      key,
      id,
      { amount: 100 },
      idempotencyKey,
    );
    await prisma.idempotencyRecord.deleteMany({
      where: { key: idempotencyKey },
    });
    const again = await postRefund(
      http,
      key,
      id,
      { amount: 100 },
      idempotencyKey,
    );
    expect(again.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    expect(await prisma.refund.count({ where: { paymentId: id } })).toBe(1);
  });

  it('requires an idempotency key (400)', async () => {
    const id = await capturedPaymentId(http, key);
    const res = await postRefund(http, key, id, { amount: 1 }, null);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('answers a timed-out refund 202, replays it as 202, and the provider keeps one refund', async () => {
    const id = await capturedPaymentId(http, key, 'pm_test_refund_timeout');
    const idempotencyKey = randomUUID();
    const res = await postRefund(
      http,
      key,
      id,
      { amount: 100 },
      idempotencyKey,
    );
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'pending', succeededAt: null });
    const replay = await postRefund(
      http,
      key,
      id,
      { amount: 100 },
      idempotencyKey,
    );
    expect(replay.status).toBe(202);
    expect(replay.body).toEqual(res.body);

    // The worker's next attempt asks the provider again with the same key.
    // The lease is written here rather than claimed: other files claim due
    // refunds of the shared database at the same time.
    const leaseToken = randomUUID();
    const row = await prisma.refund.update({
      where: { id: res.body.id },
      data: { lockedUntil: new Date(Date.now() + 30_000), leaseToken },
    });
    const finish = app.get(FinishRefund);
    await expect(
      finish.execute({ refund: toRefund(row), leaseToken }),
    ).resolves.toMatchObject({
      status: 'succeeded',
      attempts: 2,
    });
    expect(await providerRefunds(id)).toBe(1);
  });
});

describe('Listing and reading refunds (e2e, User Story 5)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp({ FAKE_PROVIDER_LATENCY_MS: '10' });
    http = app.getHttpServer();
    key = (await onboardMerchant(http)).key;
  });
  afterAll(() => app.close());

  const get = (path: string, apiKey = key) =>
    request(http).get(path).set('authorization', bearer(apiKey));

  it('lists a payment’s refunds newest first, page by page', async () => {
    const id = await capturedPaymentId(http, key);
    const ids: string[] = [];
    for (const amount of [100, 200, 300]) {
      ids.push((await postRefund(http, key, id, { amount })).body.id);
    }
    const first = await get(`/v1/payments/${id}/refunds?limit=2`);
    expect(first.status).toBe(200);
    expect(first.body.data.map((r: { id: string }) => r.id)).toEqual([
      ids[2],
      ids[1],
    ]);
    expect(first.body.data[0]).toMatchObject({
      paymentId: id,
      amount: 300,
      status: 'succeeded',
    });
    expect(first.body.data[0]).not.toHaveProperty('providerReference');
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await get(
      `/v1/payments/${id}/refunds?limit=2&cursor=${first.body.nextCursor}`,
    );
    expect(second.body).toEqual({
      data: [expect.objectContaining({ id: ids[0] })],
      nextCursor: null,
    });
  });

  it('lists nothing for a payment without refunds', async () => {
    const id = await capturedPaymentId(http, key);
    expect((await get(`/v1/payments/${id}/refunds`)).body).toEqual({
      data: [],
      nextCursor: null,
    });
  });

  it('reads one refund', async () => {
    const id = await capturedPaymentId(http, key);
    const created = await postRefund(http, key, id, { amount: 100 });
    const res = await get(`/v1/refunds/${created.body.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual(created.body);
  });

  it('answers 404 for unknown ids and for another merchant’s payment and refund (SC-006)', async () => {
    const id = await capturedPaymentId(http, key);
    const refundId = (await postRefund(http, key, id, { amount: 100 })).body.id;
    const other = (await onboardMerchant(http)).key;
    for (const [path, apiKey] of [
      [`/v1/payments/${id}/refunds`, other],
      [`/v1/refunds/${refundId}`, other],
      [`/v1/payments/${randomUUID()}/refunds`, key],
      [`/v1/refunds/${randomUUID()}`, key],
    ]) {
      const res = await get(path, apiKey);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('RESOURCE_NOT_FOUND');
    }
    expect((await get('/v1/refunds/not-a-uuid')).status).toBe(400);
  });
});
