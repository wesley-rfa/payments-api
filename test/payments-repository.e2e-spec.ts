import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { newPayment } from '../src/modules/payments/domain/payment.js';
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
});
