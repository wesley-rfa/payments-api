import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';

describe('Database migrations (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('are applied before the tests run', async () => {
    const rows = await app.get(PrismaService).$queryRaw<
      { table_name: string }[]
    >`SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('merchants', 'api_keys', 'payments', 'idempotency_keys')
      ORDER BY table_name`;
    expect(rows.map((r) => r.table_name)).toEqual([
      'api_keys',
      'idempotency_keys',
      'merchants',
      'payments',
    ]);
  });

  describe('payments constraints', () => {
    const insertPayment = async (amount: bigint, currency: string) => {
      const prisma = app.get(PrismaService);
      const merchant = await prisma.merchant.create({
        data: { name: 'Checks', email: `checks-${randomUUID()}@example.test` },
      });
      return prisma.$executeRaw`
        INSERT INTO payments (id, merchant_id, amount, currency, idempotency_key, updated_at)
        VALUES (uuidv7(), ${merchant.id}::uuid, ${amount}, ${currency}, ${randomUUID()}, now())`;
    };

    it('accepts an amount and currency inside the bounds', async () => {
      await expect(insertPayment(1n, 'BRL')).resolves.toBe(1);
      await expect(insertPayment(999_999_999_999n, 'EUR')).resolves.toBe(1);
    });

    it.each([0n, -1n, 1_000_000_000_000n])(
      'rejects the amount %s',
      async (amount) => {
        await expect(insertPayment(amount, 'USD')).rejects.toThrow(
          /payments_amount_check/,
        );
      },
    );

    it.each(['JPY', 'brl'])('rejects the currency %s', async (currency) => {
      await expect(insertPayment(100n, currency)).rejects.toThrow(
        /payments_currency_check/,
      );
    });
  });
});
