import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { newPayment } from '../src/modules/payments/domain/payment.js';
import {
  InvalidTransitionError,
  transition,
} from '../src/modules/payments/domain/payment-state-machine.js';
import type { RefundLease } from '../src/modules/payments/domain/ports.js';
import { RefundExceedsRefundableError } from '../src/modules/payments/domain/refund.js';
import { PrismaPaymentRepository } from '../src/modules/payments/infrastructure/prisma-payment.repository.js';
import { PrismaRefundRepository } from '../src/modules/payments/infrastructure/prisma-refund.repository.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

const LEASE_MS = 30_000;

describe('Refund repository (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let payments: PrismaPaymentRepository;
  let refunds: PrismaRefundRepository;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    payments = new PrismaPaymentRepository(prisma);
    refunds = new PrismaRefundRepository(prisma);
  });
  afterAll(() => app.close());

  const merchant = async () =>
    (
      await prisma.merchant.create({
        data: { name: 'Refunds Repo', email: uniqueEmail() },
      })
    ).id;

  /** A payment of 1000 BRL, authorized and captured. */
  async function captured(merchantId: string, key = 'pay') {
    const { payment } = await payments.create(
      merchantId,
      key,
      newPayment({ amount: 1_000, currency: 'BRL' }),
    );
    for (const outcome of [
      {
        action: 'confirm' as const,
        result: 'authorized' as const,
        providerReference: 'op-1',
        paymentMethod: 'pm_test_success',
      },
      { action: 'capture' as const },
    ]) {
      await payments.withLocked(merchantId, payment.id, async (locked) =>
        locked!.apply(transition(locked!.payment, outcome, new Date())),
      );
    }
    return payment.id;
  }

  async function reserved(
    merchantId: string,
    paymentId: string,
    key: string,
    amount?: number,
  ): Promise<RefundLease> {
    const result = await refunds.reserve(
      merchantId,
      paymentId,
      key,
      amount === undefined ? {} : { amount },
      LEASE_MS,
    );
    if (result.kind !== 'reserved') throw new Error(`got ${result.kind}`);
    return { refund: result.refund, leaseToken: result.leaseToken };
  }

  const outboxOf = (aggregateId: string) =>
    prisma.outboxEvent.findMany({
      where: { aggregateId },
      orderBy: { sequence: 'asc' },
    });

  describe('reserve', () => {
    it('reserves a pending refund with a lease and refund.created', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const { refund } = await reserved(merchantId, paymentId, 'r1', 300);
      expect(refund).toMatchObject({
        paymentId,
        merchantId,
        amount: 300,
        currency: 'BRL',
        status: 'pending',
        requestedAmount: 300,
        attempts: 0,
      });
      const row = await prisma.refund.findUniqueOrThrow({
        where: { id: refund.id },
      });
      expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
      expect(await outboxOf(refund.id)).toEqual([
        expect.objectContaining({
          type: 'refund.created',
          aggregateType: 'refund',
          sequence: 1,
        }),
      ]);
    });

    it('takes everything left when the amount is omitted, pending refunds included', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      await reserved(merchantId, paymentId, 'r1', 300);
      const { refund } = await reserved(merchantId, paymentId, 'r2');
      expect(refund).toMatchObject({ amount: 700, requestedAmount: null });
    });

    it('refuses an amount above what is refundable, naming it', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      await reserved(merchantId, paymentId, 'r1', 600);
      await expect(
        refunds.reserve(merchantId, paymentId, 'r2', { amount: 401 }, LEASE_MS),
      ).rejects.toEqual(new RefundExceedsRefundableError(400));
    });

    it('refuses a payment that is not captured', async () => {
      const merchantId = await merchant();
      const { payment } = await payments.create(
        merchantId,
        'p',
        newPayment({ amount: 500, currency: 'BRL' }),
      );
      await expect(
        refunds.reserve(merchantId, payment.id, 'r1', {}, LEASE_MS),
      ).rejects.toBeInstanceOf(InvalidTransitionError);
    });

    it('does not find an unknown payment even with a key already used', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      await reserved(merchantId, paymentId, 'r1', 100);
      await expect(
        refunds.reserve(
          merchantId,
          crypto.randomUUID(),
          'r1',
          { amount: 100 },
          LEASE_MS,
        ),
      ).resolves.toEqual({ kind: 'payment_not_found' });
    });

    it('does not find another merchant’s payment', async () => {
      const paymentId = await captured(await merchant());
      await expect(
        refunds.reserve(await merchant(), paymentId, 'r1', {}, LEASE_MS),
      ).resolves.toEqual({ kind: 'payment_not_found' });
    });

    it('answers a repeated key with its refund, and another request with a mismatch', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const otherPaymentId = await captured(merchantId, 'pay-2');
      const { refund } = await reserved(merchantId, paymentId, 'r1', 300);
      await expect(
        refunds.reserve(merchantId, paymentId, 'r1', { amount: 300 }, LEASE_MS),
      ).resolves.toEqual({ kind: 'existing', refund });
      for (const [payment, request] of [
        [paymentId, { amount: 301 }],
        [paymentId, { amount: 300, reason: 'duplicate' as const }],
        [otherPaymentId, { amount: 300 }],
      ] as const) {
        await expect(
          refunds.reserve(merchantId, payment, 'r1', request, LEASE_MS),
        ).resolves.toEqual({ kind: 'key_mismatch' });
      }
      expect(await prisma.refund.count({ where: { merchantId } })).toBe(1);
    });
  });

  describe('finish', () => {
    it('succeeds: refund, payment, history and both events commit together', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1', 400);
      const refund = await refunds.finish(lease, {
        kind: 'succeed',
        providerReference: 'op-9',
      });
      expect(refund).toMatchObject({
        status: 'succeeded',
        providerReference: 'op-9',
        attempts: 1,
        succeededAt: expect.any(Date),
      });
      const payment = await prisma.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      expect(payment).toMatchObject({
        status: 'captured',
        refundedAmount: 400n,
      });
      const history = await prisma.paymentEvent.findMany({
        where: { paymentId },
        orderBy: { sequence: 'asc' },
      });
      expect(history.at(-1)).toMatchObject({
        type: 'refunded',
        fromStatus: 'captured',
        toStatus: 'captured',
        refundId: refund.id,
        amount: 400n,
      });
      expect((await outboxOf(refund.id)).map((e) => e.type)).toEqual([
        'refund.created',
        'refund.succeeded',
      ]);
      expect((await outboxOf(paymentId)).at(-1)).toMatchObject({
        type: 'payment.refunded',
        payload: expect.objectContaining({
          data: { payment: expect.objectContaining({ refundedAmount: 400 }) },
        }),
      });
    });

    it('moves the payment to refunded when the last amount succeeds', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      for (const [key, amount] of [
        ['r1', 400],
        ['r2', 600],
      ] as const) {
        const lease = await reserved(merchantId, paymentId, key, amount);
        await refunds.finish(lease, {
          kind: 'succeed',
          providerReference: key,
        });
      }
      expect(
        await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }),
      ).toMatchObject({
        status: 'refunded',
        refundedAmount: 1_000n,
        refundedAt: expect.any(Date),
      });
      await expect(
        refunds.reserve(merchantId, paymentId, 'r3', {}, LEASE_MS),
      ).rejects.toBeInstanceOf(InvalidTransitionError);
    });

    it('fails a declined refund, releases its amount and leaves the payment alone', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1');
      const refund = await refunds.finish(lease, {
        kind: 'fail',
        failureCode: 'refund_declined',
        lastError: null,
      });
      expect(refund).toMatchObject({
        status: 'failed',
        failureCode: 'refund_declined',
        failedAt: expect.any(Date),
      });
      expect((await outboxOf(refund.id)).map((e) => e.type)).toEqual([
        'refund.created',
        'refund.failed',
      ]);
      expect(
        await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }),
      ).toMatchObject({ status: 'captured', refundedAmount: 0n });
      await expect(
        reserved(merchantId, paymentId, 'r2'),
      ).resolves.toMatchObject({
        refund: { amount: 1_000 },
      });
    });

    it('reschedules an unknown outcome and releases the lease', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1');
      const before = Date.now();
      const refund = await refunds.finish(lease, {
        kind: 'retry',
        delayMs: 60_000,
        lastError: 'timeout',
      });
      expect(refund).toMatchObject({ status: 'pending', attempts: 1 });
      const row = await prisma.refund.findUniqueOrThrow({
        where: { id: refund.id },
      });
      expect(row).toMatchObject({
        lastError: 'timeout',
        lockedUntil: null,
        leaseToken: null,
      });
      expect(row.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
        before + 59_000,
      );
    });

    it('changes nothing without the lease, and only once with it', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1', 100);
      const stolen = { ...lease, leaseToken: crypto.randomUUID() };
      await expect(
        refunds.finish(stolen, { kind: 'succeed', providerReference: 'x' }),
      ).resolves.toMatchObject({ status: 'pending', attempts: 0 });
      await refunds.finish(lease, { kind: 'succeed', providerReference: 'y' });
      await expect(
        refunds.finish(lease, { kind: 'succeed', providerReference: 'z' }),
      ).resolves.toMatchObject({ status: 'succeeded', providerReference: 'y' });
      expect(
        await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } }),
      ).toMatchObject({ refundedAmount: 100n });
    });
  });

  describe('claimDue', () => {
    it('leases due refunds whose lease expired, once', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1', 100);
      await refunds.finish(lease, {
        kind: 'retry',
        delayMs: 0,
        lastError: 'unavailable',
      });
      // Oldest due first: other files' due refunds cannot push it out of the batch.
      await prisma.refund.update({
        where: { id: lease.refund.id },
        data: { nextAttemptAt: new Date('2000-01-01T00:00:00Z') },
      });
      const claimed = await refunds.claimDue(100, LEASE_MS);
      const mine = claimed.filter((c) => c.refund.id === lease.refund.id);
      expect(mine).toHaveLength(1);
      expect(mine[0].leaseToken).not.toBe(lease.leaseToken);
      const again = await refunds.claimDue(100, LEASE_MS);
      expect(again.some((c) => c.refund.id === lease.refund.id)).toBe(false);
    });

    it('takes over a refund whose holder stopped with the lease, and fences the old holder out', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1', 100);
      // The request's instance died mid-call: its lease is still set, and expires.
      await prisma.refund.update({
        where: { id: lease.refund.id },
        data: {
          lockedUntil: new Date(Date.now() - 1_000),
          nextAttemptAt: new Date('2000-01-01T00:00:00Z'),
        },
      });
      const mine = (await refunds.claimDue(100, LEASE_MS)).filter(
        (c) => c.refund.id === lease.refund.id,
      );
      expect(mine).toHaveLength(1);
      await expect(
        refunds.finish(lease, { kind: 'succeed', providerReference: 'old' }),
      ).resolves.toMatchObject({ status: 'pending', attempts: 0 });
      await expect(
        refunds.finish(mine[0], { kind: 'succeed', providerReference: 'new' }),
      ).resolves.toMatchObject({
        status: 'succeeded',
        providerReference: 'new',
      });
    });

    it('leaves a refund leased by its request alone', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const lease = await reserved(merchantId, paymentId, 'r1', 100);
      const claimed = await refunds.claimDue(100, LEASE_MS);
      expect(claimed.some((c) => c.refund.id === lease.refund.id)).toBe(false);
    });
  });

  describe('reading', () => {
    it('finds and lists only the merchant’s refunds, newest first', async () => {
      const merchantId = await merchant();
      const paymentId = await captured(merchantId);
      const first = await reserved(merchantId, paymentId, 'r1', 100);
      const second = await reserved(merchantId, paymentId, 'r2', 100);
      await expect(
        refunds.findById(merchantId, first.refund.id),
      ).resolves.toMatchObject({ id: first.refund.id });
      await expect(
        refunds.findById(await merchant(), first.refund.id),
      ).resolves.toBeNull();
      const page = await refunds.listForPayment(merchantId, paymentId, null, 1);
      expect(page!.map((r) => r.id)).toEqual([second.refund.id]);
      const next = await refunds.listForPayment(
        merchantId,
        paymentId,
        second.refund.id,
        10,
      );
      expect(next!.map((r) => r.id)).toEqual([first.refund.id]);
      await expect(
        refunds.listForPayment(await merchant(), paymentId, null, 10),
      ).resolves.toBeNull();
    });
  });
});
