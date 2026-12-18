import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { AppConfigService } from '../src/config/app-config.service.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { newPayment } from '../src/modules/payments/domain/payment.js';
import { transition } from '../src/modules/payments/domain/payment-state-machine.js';
import { runWithRequestId } from '../src/shared/context/request-context.js';
import { AppException } from '../src/shared/errors/app.exception.js';
import { PrismaPaymentRepository } from '../src/modules/payments/infrastructure/prisma-payment.repository.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

describe('Payment repository (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let payments: PrismaPaymentRepository;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    payments = new PrismaPaymentRepository(prisma);
  });
  afterAll(() => app.close());

  const merchant = async () =>
    (
      await prisma.merchant.create({
        data: { name: 'Payments Repo', email: uniqueEmail() },
      })
    ).id;

  const request = newPayment({
    amount: 1050,
    currency: 'BRL',
    description: 'Order 1',
    metadata: { orderId: '1' },
  });

  it('creates a pending payment with integer amount', async () => {
    const merchantId = await merchant();
    const { payment, created } = await payments.create(
      merchantId,
      'k1',
      request,
    );
    expect(created).toBe(true);
    expect(payment).toMatchObject({
      merchantId,
      amount: 1050,
      currency: 'BRL',
      status: 'pending',
      description: 'Order 1',
      metadata: { orderId: '1' },
      idempotencyKey: 'k1',
    });
    expect(typeof payment.amount).toBe('number');
  });

  it('returns the existing payment for a key that already created one', async () => {
    const merchantId = await merchant();
    const first = await payments.create(merchantId, 'k', request);
    const again = await payments.create(merchantId, 'k', {
      ...request,
      amount: 9999,
    });
    expect(again).toEqual({ payment: first.payment, created: false });
    expect(await prisma.payment.count({ where: { merchantId } })).toBe(1);
  });

  it('keeps keys separate per merchant', async () => {
    const a = await payments.create(await merchant(), 'same', request);
    const b = await payments.create(await merchant(), 'same', request);
    expect(a.created && b.created).toBe(true);
    expect(a.payment.id).not.toBe(b.payment.id);
  });

  it('round-trips the largest amount exactly', async () => {
    const { payment } = await payments.create(await merchant(), 'max', {
      ...request,
      amount: 999_999_999_999,
    });
    expect(payment.amount).toBe(999_999_999_999);
  });

  it('lists newest first with keyset pagination, merchant-scoped', async () => {
    const merchantId = await merchant();
    const ids: string[] = [];
    for (const key of ['a', 'b', 'c']) {
      ids.push((await payments.create(merchantId, key, request)).payment.id);
    }
    await payments.create(await merchant(), 'other', request);

    const first = await payments.list(merchantId, null, 2);
    expect(first.map((p) => p.id)).toEqual([ids[2], ids[1]]);
    const rest = await payments.list(merchantId, ids[1]!, 2);
    expect(rest.map((p) => p.id)).toEqual([ids[0]]);
  });

  it('finds a payment only for its merchant', async () => {
    const merchantId = await merchant();
    const { payment } = await payments.create(merchantId, 'k', request);
    expect(await payments.findById(merchantId, payment.id)).toEqual(payment);
    expect(await payments.findById(await merchant(), payment.id)).toBeNull();
    expect(await payments.findById(merchantId, randomUUID())).toBeNull();
  });

  it('writes the created event with the payment', async () => {
    const merchantId = await merchant();
    const { payment } = await payments.create(
      merchantId,
      randomUUID(),
      request,
    );
    const events = await payments.listEvents(merchantId, payment.id, null, 10);
    expect(events).toEqual([
      expect.objectContaining({
        paymentId: payment.id,
        type: 'created',
        fromStatus: null,
        toStatus: 'pending',
        occurredAt: payment.createdAt,
        sequence: 1,
      }),
    ]);
  });

  /** The outbox rows of one payment, oldest first. */
  const outboxOf = (paymentId: string) =>
    prisma.outboxEvent.findMany({
      where: { aggregateType: 'payment', aggregateId: paymentId },
      orderBy: { sequence: 'asc' },
    });

  it('records the payment.created event in the outbox (feature 004)', async () => {
    const merchantId = await merchant();
    const { payment } = await runWithRequestId('req-create-1', () =>
      payments.create(merchantId, randomUUID(), request),
    );
    const rows = await outboxOf(payment.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'payment.created',
      schemaVersion: 1,
      merchantId,
      sequence: 1,
      occurredAt: payment.createdAt,
      publishedAt: null,
      attempts: 0,
      correlationId: 'req-create-1',
      payload: {
        paymentId: payment.id,
        previousStatus: null,
        data: { payment: { id: payment.id, status: 'pending', amount: 1050 } },
      },
    });
  });

  it('records no second event when the key already created the payment', async () => {
    const merchantId = await merchant();
    const first = await payments.create(merchantId, 'dup', request);
    await payments.create(merchantId, 'dup', request);
    expect(await outboxOf(first.payment.id)).toHaveLength(1);
  });

  describe('withLocked', () => {
    const cancel = (now = new Date()) => ({
      ...transition(
        { status: 'pending', amount: 1, refundedAmount: 0 },
        { action: 'cancel' },
        now,
      ),
    });

    it('applies a transition and its history entry together', async () => {
      const merchantId = await merchant();
      const { payment } = await payments.create(
        merchantId,
        randomUUID(),
        request,
      );
      const updated = await payments.withLocked(
        merchantId,
        payment.id,
        (locked) => locked!.apply(cancel()),
      );
      expect(updated).toMatchObject({
        status: 'canceled',
        canceledAt: expect.any(Date),
      });
      const events = await payments.listEvents(
        merchantId,
        payment.id,
        null,
        10,
      );
      expect(events!.map((e) => e.type)).toEqual(['created', 'canceled']);
      expect(events!.map((e) => e.sequence)).toEqual([1, 2]);
      const rows = await outboxOf(payment.id);
      expect(rows.map((r) => [r.type, r.sequence])).toEqual([
        ['payment.created', 1],
        ['payment.canceled', 2],
      ]);
      expect(rows[1]).toMatchObject({
        correlationId: null,
        payload: {
          previousStatus: 'pending',
          data: { payment: { status: 'canceled' } },
        },
      });
    });

    it('rolls back both writes when the work fails after applying', async () => {
      const merchantId = await merchant();
      const { payment } = await payments.create(
        merchantId,
        randomUUID(),
        request,
      );
      await expect(
        payments.withLocked(merchantId, payment.id, async (locked) => {
          await locked!.apply(cancel());
          throw new Error('provider exploded');
        }),
      ).rejects.toThrow('provider exploded');
      expect((await payments.findById(merchantId, payment.id))!.status).toBe(
        'pending',
      );
      expect(
        await payments.listEvents(merchantId, payment.id, null, 10),
      ).toHaveLength(1);
      expect(await outboxOf(payment.id)).toHaveLength(1);
    });

    it('gives null for another merchant’s payment and lists no events for it', async () => {
      const owner = await merchant();
      const other = await merchant();
      const { payment } = await payments.create(owner, randomUUID(), request);
      await expect(
        payments.withLocked(other, payment.id, (locked) =>
          Promise.resolve(locked),
        ),
      ).resolves.toBeNull();
      expect(await payments.listEvents(other, payment.id, null, 10)).toBeNull();
    });

    it('serializes concurrent callers: the second sees the first one’s change', async () => {
      const merchantId = await merchant();
      const { payment } = await payments.create(
        merchantId,
        randomUUID(),
        request,
      );
      const seen: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const first = payments.withLocked(
        merchantId,
        payment.id,
        async (locked) => {
          seen.push(`first saw ${locked!.payment.status}`);
          await gate;
          return locked!.apply(cancel());
        },
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      const second = payments.withLocked(merchantId, payment.id, (locked) => {
        seen.push(`second saw ${locked!.payment.status}`);
        return Promise.resolve();
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      release();
      await Promise.all([first, second]);
      expect(seen).toEqual(['first saw pending', 'second saw canceled']);
    });

    it('answers 503 with Retry-After when the row lock is held too long', async () => {
      const merchantId = await merchant();
      const { payment } = await payments.create(
        merchantId,
        randomUUID(),
        request,
      );
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const holder = payments.withLocked(merchantId, payment.id, () => gate);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const waiter = payments
        .withLocked(merchantId, payment.id, () => Promise.resolve('got it'))
        .catch((error: unknown) => error);
      const error = await waiter;
      release();
      await holder;
      expect(error).toBeInstanceOf(AppException);
      expect(error).toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        retryAfterSeconds: 1,
      });
    }, 15_000);

    it('answers 503, not 500, when the pool has no free connection', async () => {
      const config = {
        get: (key: string) =>
          key === 'DATABASE_POOL_MAX' ? 2 : process.env[key],
      } as unknown as AppConfigService;
      const small = new PrismaService(config);
      const repo = new PrismaPaymentRepository(small);
      const merchantId = await merchant();
      const ids = await Promise.all(
        [1, 2, 3].map(
          async () =>
            (await payments.create(merchantId, randomUUID(), request)).payment
              .id,
        ),
      );
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      try {
        const holders = ids
          .slice(0, 2)
          .map((id) => repo.withLocked(merchantId, id, () => gate));
        await new Promise((resolve) => setTimeout(resolve, 200));
        const error = await repo
          .withLocked(merchantId, ids[2]!, () => Promise.resolve('got it'))
          .catch((thrown: unknown) => thrown);
        release();
        await Promise.all(holders);
        expect(error).toBeInstanceOf(AppException);
        expect(error).toMatchObject({
          code: 'SERVICE_UNAVAILABLE',
          retryAfterSeconds: 1,
        });
      } finally {
        release();
        await small.$disconnect();
      }
    }, 15_000);
  });
});
