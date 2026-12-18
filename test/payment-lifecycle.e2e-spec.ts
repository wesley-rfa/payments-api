import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import { confirmWith, createdPaymentId } from './support/payments.js';

describe('Payment lifecycle: confirm (e2e, User Story 1)', () => {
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

  const newPayment = () => createdPaymentId(http, key);
  const getPayment = (id: string) =>
    request(http).get(`/v1/payments/${id}`).set('authorization', bearer(key));
  const historyOf = (paymentId: string) =>
    prisma.paymentEvent.findMany({
      where: { paymentId },
      orderBy: { id: 'asc' },
    });

  it('authorizes with pm_test_success', async () => {
    const id = await newPayment();
    const res = await confirmWith(http, key, id, 'pm_test_success');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id,
      status: 'authorized',
      paymentMethod: 'pm_test_success',
      failureCode: null,
      authorizedAt: expect.any(String),
      failedAt: null,
    });
    expect(res.body).not.toHaveProperty('providerReference');
    expect((await getPayment(id)).body.status).toBe('authorized');
    const history = await historyOf(id);
    expect(history.map((e) => [e.type, e.fromStatus, e.toStatus])).toEqual([
      ['created', null, 'pending'],
      ['authorized', 'pending', 'authorized'],
    ]);
  });

  it.each([
    ['pm_test_declined', 'card_declined'],
    ['pm_test_insufficient_funds', 'insufficient_funds'],
  ])('fails %s with %s', async (token, failureCode) => {
    const id = await newPayment();
    const res = await confirmWith(http, key, id, token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'failed',
      failureCode,
      paymentMethod: token,
      failedAt: expect.any(String),
      authorizedAt: null,
    });
    expect((await historyOf(id)).at(-1)).toMatchObject({
      type: 'failed',
      failureCode,
    });
  });

  it.each([
    ['no body', undefined],
    ['a missing token', {}],
    ['an unknown token', { paymentMethod: 'pm_live_123' }],
    ['a card number', { paymentMethod: '4242424242424242' }],
  ])(
    'rejects %s with 400 and leaves the payment pending',
    async (_label, body) => {
      const id = await newPayment();
      const res = await request(http)
        .post(`/v1/payments/${id}/confirm`)
        .set('authorization', bearer(key))
        .send(body as object);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect((await getPayment(id)).body.status).toBe('pending');
    },
  );

  it('answers 409 with the current status when the payment is not pending', async () => {
    const id = await newPayment();
    await confirmWith(http, key, id, 'pm_test_declined');
    const res = await confirmWith(http, key, id, 'pm_test_success');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'PAYMENT_INVALID_TRANSITION',
      status: 409,
    });
    expect(res.body.detail).toContain('failed');
    expect(res.body.detail).toContain('confirm');
    const pt = await confirmWith(http, key, id, 'pm_test_success').set(
      'accept-language',
      'pt-BR',
    );
    expect(pt.body.code).toBe('PAYMENT_INVALID_TRANSITION');
    expect(pt.body.title).not.toBe(res.body.title);
    expect((await historyOf(id)).map((e) => e.type)).toEqual([
      'created',
      'failed',
    ]);
  });

  it('answers 404 for an unknown payment and 400 for a malformed id', async () => {
    const missing = await confirmWith(
      http,
      key,
      randomUUID(),
      'pm_test_success',
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('RESOURCE_NOT_FOUND');
    const malformed = await confirmWith(
      http,
      key,
      'not-a-uuid',
      'pm_test_success',
    );
    expect(malformed.status).toBe(400);
  });

  it('replays a confirm sent again with the same idempotency key', async () => {
    const id = await newPayment();
    const idempotencyKey = randomUUID();
    const first = await confirmWith(
      http,
      key,
      id,
      'pm_test_success',
      idempotencyKey,
    );
    const again = await confirmWith(
      http,
      key,
      id,
      'pm_test_success',
      idempotencyKey,
    );
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await historyOf(id)).toHaveLength(2);
  });
});
