import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PaymentRepository } from '../src/modules/payments/domain/ports.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import { confirmWith, createdPaymentId } from './support/payments.js';

/**
 * With every pooled connection held by payment transitions, other requests
 * (authentication, idempotency, reads) answer 503 with Retry-After, never 500
 * (SC-007, decision 039). Its own file: the pool size is read on load.
 */
describe('Requests while the pool is full (e2e, SC-007)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let payments: PaymentRepository;
  let key: string;
  let merchantId: string;

  beforeAll(async () => {
    app = await createTestApp({ DATABASE_POOL_MAX: '2' });
    http = app.getHttpServer();
    payments = app.get(PaymentRepository);
    const merchant = await onboardMerchant(http);
    key = merchant.key;
    merchantId = merchant.merchant.id;
  });
  afterAll(() => app.close());

  it('answers 503 to authenticated and keyed requests, and works again once freed', async () => {
    const held = [
      await createdPaymentId(http, key),
      await createdPaymentId(http, key),
    ];
    const target = await createdPaymentId(http, key);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const holders = held.map((id) =>
      payments.withLocked(merchantId, id, () => gate),
    );
    const idempotencyKey = randomUUID();
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));

      const read = await request(http)
        .get('/v1/payments')
        .set('authorization', bearer(key));
      expect(read.status).toBe(503);
      expect(read.body.code).toBe('SERVICE_UNAVAILABLE');
      expect(read.headers['retry-after']).toBe('1');

      const keyed = await confirmWith(
        http,
        key,
        target,
        'pm_test_success',
        idempotencyKey,
      );
      expect(keyed.status).toBe(503);
      expect(keyed.headers['retry-after']).toBe('1');
    } finally {
      release();
      await Promise.all(holders);
    }

    const retry = await confirmWith(
      http,
      key,
      target,
      'pm_test_success',
      idempotencyKey,
    );
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe('authorized');
  }, 30_000);
});
