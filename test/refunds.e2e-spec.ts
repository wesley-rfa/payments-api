import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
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
