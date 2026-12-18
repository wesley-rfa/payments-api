import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { createDatabase, deployMigrations } from './support/databases.js';
import { onboardMerchant } from './support/merchants.js';
import {
  capturedPaymentId,
  PAYMENT_BODY,
  postRefund,
} from './support/payments.js';

const AMOUNT = 1_000;

/**
 * A database of its own: the worker claims every due refund it can see, so a
 * shared database would let it finish other files' refunds.
 */
async function isolatedDatabase(prefix: string): Promise<string> {
  const url = await createDatabase(prefix);
  await deployMigrations(url);
  return url;
}

/** Short retries, a fast provider and the worker on. */
const retryEnv = (databaseUrl: string, workerEnabled = true) => ({
  DATABASE_URL: databaseUrl,
  REFUND_WORKER_ENABLED: String(workerEnabled),
  REFUND_RETRY_POLL_MS: '50',
  REFUND_MAX_ATTEMPTS: '3',
  REFUND_RETRY_BASE_MS: '50',
  REFUND_RETRY_MAX_MS: '200',
  PROVIDER_TIMEOUT_MS: '300',
  PROVIDER_MAX_RETRIES: '0',
  FAKE_PROVIDER_LATENCY_MS: '5',
});

async function eventually<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('Refund declines, outages and timeouts (e2e, User Story 4)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp(
      retryEnv(await isolatedDatabase('refund_retries')),
    );
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    key = (await onboardMerchant(http)).key;
  }, 60_000);
  afterAll(() => app.close());

  const captured = (paymentMethod: string) =>
    capturedPaymentId(http, key, paymentMethod, {
      ...PAYMENT_BODY,
      amount: AMOUNT,
    });
  const refundRow = (id: string) =>
    prisma.refund.findUniqueOrThrow({ where: { id } });
  const refundable = async (paymentId: string) => {
    const res = await postRefund(http, key, paymentId, { amount: AMOUNT + 1 });
    expect(res.body.code).toBe('REFUND_EXCEEDS_REFUNDABLE');
    return res.body.details.refundableAmount as number;
  };
  const providerRefunds = (paymentId: string) =>
    prisma.fakeProviderOperation.count({
      where: { paymentReference: paymentId, operation: 'refund' },
    });

  it('fails a declined refund at once (201) and releases its amount', async () => {
    const id = await captured('pm_test_refund_declined');
    const res = await postRefund(http, key, id, { amount: 300 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'failed',
      failureCode: 'refund_declined',
      failedAt: expect.any(String),
    });
    expect(await refundable(id)).toBe(AMOUNT);
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ status: 'captured', refundedAmount: 0n });
  });

  it('answers a timed-out refund 202 and finishes it in the background, once (SC-002)', async () => {
    const id = await captured('pm_test_refund_timeout');
    const res = await postRefund(http, key, id, { amount: 400 });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('pending');
    const done = await eventually(
      () => refundRow(res.body.id),
      (row) => row.status !== 'pending',
    );
    expect(done).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(await providerRefunds(id)).toBe(1);
    expect(
      await prisma.payment.findUniqueOrThrow({ where: { id } }),
    ).toMatchObject({ status: 'captured', refundedAmount: 400n });
  });

  it('holds a pending amount against another refund, then gives up after the last unavailable attempt', async () => {
    const id = await captured('pm_test_refund_unavailable');
    const res = await postRefund(http, key, id, { amount: 100 });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('pending');
    // The pending refund still holds its 100.
    expect(await refundable(id)).toBe(AMOUNT - 100);

    const done = await eventually(
      () => refundRow(res.body.id),
      (row) => row.status !== 'pending',
    );
    expect(done).toMatchObject({
      status: 'failed',
      failureCode: 'provider_unavailable',
      attempts: 3,
      lastError: 'unavailable',
    });
    expect(await refundable(id)).toBe(AMOUNT);
    expect(await providerRefunds(id)).toBe(0);
  });
});

describe('Refund worker after a restart (e2e, User Story 4)', () => {
  it('finishes a refund left pending by a stopped instance', async () => {
    const databaseUrl = await isolatedDatabase('refund_restart');
    // First instance: no worker, so the refund stays pending when it stops.
    const first = await createTestApp(retryEnv(databaseUrl, false));
    const http = first.getHttpServer();
    const key = (await onboardMerchant(http)).key;
    const id = await capturedPaymentId(http, key, 'pm_test_refund_timeout', {
      ...PAYMENT_BODY,
      amount: AMOUNT,
    });
    const res = await postRefund(http, key, id, { amount: 250 });
    expect(res.status).toBe(202);
    await first.close();

    const second = await createTestApp(retryEnv(databaseUrl));
    try {
      const prisma = second.get(PrismaService);
      const done = await eventually(
        () => prisma.refund.findUniqueOrThrow({ where: { id: res.body.id } }),
        (row) => row.status !== 'pending',
      );
      expect(done.status).toBe('succeeded');
      expect(
        (await prisma.payment.findUniqueOrThrow({ where: { id } }))
          .refundedAmount,
      ).toBe(250n);
    } finally {
      await second.close();
    }
  }, 60_000);
});
