import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import { PAYMENT_BODY, postPayment } from './support/payments.js';

describe('Payments (e2e)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;
  let merchantId: string;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    const merchant = await onboardMerchant(http);
    key = merchant.key;
    merchantId = merchant.merchant.id;
  });
  afterAll(() => app.close());

  const count = () => prisma.payment.count({ where: { merchantId } });

  describe('POST /v1/payments (User Story 1)', () => {
    it('creates a pending payment', async () => {
      const res = await postPayment(http, key);
      expect(res.status).toBe(201);
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      expect(res.body).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        amount: 1050,
        currency: 'BRL',
        status: 'pending',
        description: 'Order 1001',
        metadata: { orderId: '1001' },
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
    });

    it('defaults description to null and metadata to {}', async () => {
      const res = await postPayment(http, key, { amount: 1, currency: 'USD' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ description: null, metadata: {} });
    });

    const invalid: [string, unknown, string][] = [
      ['zero amount', { ...PAYMENT_BODY, amount: 0 }, 'body.amount'],
      ['negative amount', { ...PAYMENT_BODY, amount: -1 }, 'body.amount'],
      ['decimal amount', { ...PAYMENT_BODY, amount: 10.5 }, 'body.amount'],
      ['string amount', { ...PAYMENT_BODY, amount: '1050' }, 'body.amount'],
      ['amount above max', { ...PAYMENT_BODY, amount: 1e12 }, 'body.amount'],
      [
        'lower-case currency',
        { ...PAYMENT_BODY, currency: 'brl' },
        'body.currency',
      ],
      [
        'unknown currency',
        { ...PAYMENT_BODY, currency: 'JPY' },
        'body.currency',
      ],
      [
        'long description',
        { ...PAYMENT_BODY, description: 'x'.repeat(256) },
        'body.description',
      ],
      [
        'NUL in description',
        { ...PAYMENT_BODY, description: 'a\u0000b' },
        'body.description',
      ],
      [
        '21 metadata keys',
        {
          ...PAYMENT_BODY,
          metadata: Object.fromEntries(
            Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v']),
          ),
        },
        'body.metadata',
      ],
      [
        '41-char metadata key',
        { ...PAYMENT_BODY, metadata: { ['k'.repeat(41)]: 'v' } },
        'body.metadata',
      ],
      [
        '501-char metadata value',
        { ...PAYMENT_BODY, metadata: { k: 'v'.repeat(501) } },
        'body.metadata.k',
      ],
      [
        'non-string metadata value',
        { ...PAYMENT_BODY, metadata: { k: 1 } },
        'body.metadata.k',
      ],
      [
        'NUL in metadata key',
        { ...PAYMENT_BODY, metadata: { 'a\u0000': 'v' } },
        'body.metadata',
      ],
      [
        'NUL in metadata value',
        { ...PAYMENT_BODY, metadata: { k: 'a\u0000' } },
        'body.metadata.k',
      ],
      ['unknown field', { ...PAYMENT_BODY, customer: 'x' }, 'body'],
    ];

    it.each(invalid)(
      'rejects %s with 400 and creates nothing',
      async (_name, body, path) => {
        const before = await count();
        const res = await postPayment(http, key, body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(
          (res.body.errors as { path: string }[]).some((e) =>
            e.path.startsWith(path),
          ),
        ).toBe(true);
        expect(await count()).toBe(before);
      },
    );

    it('requires an idempotency key', async () => {
      const before = await count();
      const res = await postPayment(http, key, PAYMENT_BODY, null);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
      expect(await count()).toBe(before);
    });

    it.each([
      ['empty', ''],
      ['256 characters', 'x'.repeat(256)],
      ['non-ASCII', 'pedido-ç'],
    ])(
      'rejects an %s idempotency key on headers.idempotency-key',
      async (_name, value) => {
        const before = await count();
        const res = await request(http)
          .post('/v1/payments')
          .set('authorization', bearer(key))
          .set('idempotency-key', value)
          .send(PAYMENT_BODY);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(res.body.errors[0].path).toBe('headers.idempotency-key');
        expect(await count()).toBe(before);
      },
    );

    it('requires an API key', async () => {
      const res = await request(http)
        .post('/v1/payments')
        .set('idempotency-key', 'k')
        .send(PAYMENT_BODY);
      expect(res.status).toBe(401);
    });
  });
});
