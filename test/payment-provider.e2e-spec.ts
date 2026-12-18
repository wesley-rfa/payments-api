import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { FakeProviderService } from '../src/modules/fake-provider/fake-provider.service.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  confirmWith,
  createdPaymentId,
  paymentAction,
} from './support/payments.js';

/** Provider outages (User Story 2), with short time limits to keep it fast. */
describe('Payment provider outages (e2e, User Story 2)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let fake: FakeProviderService;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp({
      PROVIDER_TIMEOUT_MS: '300',
      FAKE_PROVIDER_LATENCY_MS: '10',
    });
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    fake = app.get(FakeProviderService);
    key = (await onboardMerchant(http)).key;
  });
  afterAll(() => app.close());

  const newPayment = () => createdPaymentId(http, key);
  const statusOf = async (id: string) =>
    (
      await request(http)
        .get(`/v1/payments/${id}`)
        .set('authorization', bearer(key))
    ).body.status as string;
  const historyOf = (paymentId: string) =>
    prisma.paymentEvent.findMany({ where: { paymentId } });
  const providerRows = (paymentReference: string) =>
    prisma.fakeProviderOperation.findMany({
      where: { paymentReference },
      orderBy: { id: 'asc' },
    });
  /** The provider's late answer to an abandoned call, so it does not leak into the next test. */
  const lateAnswer = () => new Promise((resolve) => setTimeout(resolve, 900));

  const expectOutage = (res: request.Response) => {
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('PROVIDER_UNAVAILABLE');
    expect(res.headers['retry-after']).toBe('1');
  };

  it('answers 503 for an unavailable provider and changes nothing', async () => {
    const id = await newPayment();
    expectOutage(
      await confirmWith(http, key, id, 'pm_test_provider_unavailable'),
    );
    expect(await statusOf(id)).toBe('pending');
    expect(await historyOf(id)).toHaveLength(1);
    expect(await providerRows(id)).toHaveLength(0);
  });

  it('retries a flaky provider inside the request and authorizes once', async () => {
    const id = await newPayment();
    const res = await confirmWith(http, key, id, 'pm_test_flaky');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('authorized');
    expect(await providerRows(id)).toHaveLength(1);
  });

  it('after a timeout, a second confirm gets the recorded authorization (SC-002)', async () => {
    const id = await newPayment();
    expectOutage(await confirmWith(http, key, id, 'pm_test_timeout'));
    expect(await statusOf(id)).toBe('pending');

    const again = await confirmWith(http, key, id, 'pm_test_declined');
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({
      status: 'authorized',
      paymentMethod: 'pm_test_timeout',
    });
    const rows = await providerRows(id);
    expect(rows.map((r) => [r.operation, r.outcome])).toEqual([
      ['authorize', 'succeeded'],
    ]);
    await lateAnswer();
  });

  it('cancel after a timed-out confirm voids the authorization at the provider', async () => {
    const id = await newPayment();
    expectOutage(await confirmWith(http, key, id, 'pm_test_timeout'));
    const res = await paymentAction(http, key, id, 'cancel');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('canceled');
    const rows = await providerRows(id);
    expect(rows.map((r) => [r.operation, r.outcome])).toEqual([
      ['authorize', 'succeeded'],
      ['void', 'succeeded'],
    ]);
    await lateAnswer();
  });

  it.each([
    ['capture', 'captured'],
    ['cancel', 'canceled'],
  ] as const)(
    'a %s that times out stays authorized; the retry gets the recorded outcome',
    async (action, finalStatus) => {
      const id = await newPayment();
      expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
        200,
      );
      fake.failNextCalls(
        action === 'capture' ? 'capture' : 'void',
        1,
        'timeout',
      );

      expectOutage(await paymentAction(http, key, id, action));
      expect(await statusOf(id)).toBe('authorized');

      const retry = await paymentAction(http, key, id, action);
      expect(retry.status).toBe(200);
      expect(retry.body.status).toBe(finalStatus);
      const operation = action === 'capture' ? 'capture' : 'void';
      expect(
        (await providerRows(id)).filter((r) => r.operation === operation),
      ).toHaveLength(1);
      await lateAnswer();
    },
  );

  it.each([
    ['capture', 'cancel', 'captured'],
    ['cancel', 'capture', 'canceled'],
  ] as const)(
    'a %s that timed out, then a %s: the payment follows the provider and answers 409',
    async (first, second, finalStatus) => {
      const id = await newPayment();
      expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
        200,
      );
      fake.failNextCalls(
        first === 'capture' ? 'capture' : 'void',
        1,
        'timeout',
      );
      expectOutage(await paymentAction(http, key, id, first));

      const other = await paymentAction(http, key, id, second);
      expect(other.status).toBe(409);
      expect(other.body.code).toBe('PAYMENT_INVALID_TRANSITION');
      expect(await statusOf(id)).toBe(finalStatus);
      expect((await historyOf(id)).map((e) => e.type)).toContain(finalStatus);
      // Asking again is a plain 409 now, never a 500.
      expect((await paymentAction(http, key, id, second)).status).toBe(409);
      await lateAnswer();
    },
  );

  it('a confirm that got 503 can be retried with the same idempotency key', async () => {
    const id = await newPayment();
    const idempotencyKey = randomUUID();
    fake.failNextCalls('authorize', 3, 'unavailable');
    expectOutage(
      await confirmWith(http, key, id, 'pm_test_success', idempotencyKey),
    );
    const retry = await confirmWith(
      http,
      key,
      id,
      'pm_test_success',
      idempotencyKey,
    );
    expect(retry.status).toBe(200);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
    expect(retry.body.status).toBe('authorized');
  });
});
