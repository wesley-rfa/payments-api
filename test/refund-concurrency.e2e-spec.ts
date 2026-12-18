import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { onboardMerchant } from './support/merchants.js';
import {
  capturedPaymentId,
  PAYMENT_BODY,
  postRefund,
} from './support/payments.js';

const AMOUNT = 1_000;
const ROUNDS = 20;

describe('Concurrent refunds (e2e, User Story 2)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp({ FAKE_PROVIDER_LATENCY_MS: '5' });
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    key = (await onboardMerchant(http)).key;
  });
  afterAll(() => app.close());

  const captured = () =>
    capturedPaymentId(http, key, 'pm_test_success', {
      ...PAYMENT_BODY,
      amount: AMOUNT,
    });

  const providerRefunds = (paymentId: string) =>
    prisma.fakeProviderOperation.count({
      where: { paymentReference: paymentId, operation: 'refund' },
    });

  it(`20 refunds of 10% at once: exactly 10 succeed, ${ROUNDS} times (SC-001)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const id = await captured();
      const answers = await Promise.all(
        Array.from({ length: 20 }, () =>
          postRefund(http, key, id, { amount: AMOUNT / 10 }),
        ),
      );
      const statuses = answers.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([
        ...Array<number>(10).fill(201),
        ...Array<number>(10).fill(409),
      ]);
      // Nothing left: the refundable amount is 0, or, once the last refund
      // finished, the payment is already refunded.
      for (const res of answers.filter((r) => r.status === 409)) {
        expect([
          'REFUND_EXCEEDS_REFUNDABLE',
          'PAYMENT_INVALID_TRANSITION',
        ]).toContain(res.body.code);
      }
      const payment = await prisma.payment.findUniqueOrThrow({
        where: { id },
      });
      expect(payment).toMatchObject({
        status: 'refunded',
        refundedAmount: BigInt(AMOUNT),
      });
      expect(await providerRefunds(id)).toBe(10);
      expect(
        await prisma.refund.count({
          where: { paymentId: id, status: 'succeeded' },
        }),
      ).toBe(10);
    }
  }, 120_000);

  it('a full refund and a partial one at once: exactly one succeeds', async () => {
    for (let round = 0; round < 5; round += 1) {
      const id = await captured();
      const answers = await Promise.all([
        postRefund(http, key, id, { amount: AMOUNT }),
        postRefund(http, key, id, { amount: 100 }),
      ]);
      expect(answers.map((res) => res.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      const payment = await prisma.payment.findUniqueOrThrow({ where: { id } });
      const won = answers.find((res) => res.status === 201)!.body.amount;
      expect(payment.refundedAmount).toBe(BigInt(won));
      expect(await providerRefunds(id)).toBe(1);
    }
  });
});
