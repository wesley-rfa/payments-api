import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  confirmWith,
  createdPaymentId,
  paymentAction,
} from './support/payments.js';

/** Concurrent transitions of one payment (User Story 4). */
describe('Payment concurrency (e2e, User Story 4)', () => {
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

  const authorizedPayment = async () => {
    const id = await createdPaymentId(http, key);
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    return id;
  };
  const statuses = (responses: request.Response[]) =>
    responses.map((r) => r.status).sort((a, b) => a - b);
  const rows = (paymentReference: string, operation: string) =>
    prisma.fakeProviderOperation.count({
      where: { paymentReference, operation },
    });
  const events = (
    paymentId: string,
    type: 'authorized' | 'captured' | 'canceled',
  ) => prisma.paymentEvent.count({ where: { paymentId, type } });

  it('20 concurrent captures: exactly one wins, in 20 of 20 runs (SC-001)', async () => {
    for (let run = 0; run < 20; run += 1) {
      const id = await authorizedPayment();
      const responses = await Promise.all(
        Array.from({ length: 20 }, () =>
          paymentAction(http, key, id, 'capture'),
        ),
      );
      expect(statuses(responses)).toEqual([
        200,
        ...Array<number>(19).fill(409),
      ]);
      expect(await rows(id, 'capture')).toBe(1);
      expect(await events(id, 'captured')).toBe(1);
    }
  }, 120_000);

  it('capture and cancel at once: one wins and the final state matches it', async () => {
    for (let run = 0; run < 5; run += 1) {
      const id = await authorizedPayment();
      const [capture, cancel] = await Promise.all([
        paymentAction(http, key, id, 'capture'),
        paymentAction(http, key, id, 'cancel'),
      ]);
      expect([capture.status, cancel.status].sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      const winner = capture.status === 200 ? 'captured' : 'canceled';
      const final = await request(http)
        .get(`/v1/payments/${id}`)
        .set('authorization', bearer(key));
      expect(final.body.status).toBe(winner);
      expect((await rows(id, 'capture')) + (await rows(id, 'void'))).toBe(1);
    }
  }, 60_000);

  it('10 concurrent confirms: one authorization at the provider', async () => {
    const id = await createdPaymentId(http, key);
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        confirmWith(http, key, id, 'pm_test_success'),
      ),
    );
    expect(statuses(responses)).toEqual([200, ...Array<number>(9).fill(409)]);
    expect(await rows(id, 'authorize')).toBe(1);
    expect(await events(id, 'authorized')).toBe(1);
  }, 30_000);
});
