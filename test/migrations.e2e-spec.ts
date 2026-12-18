import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaPg } from '@prisma/adapter-pg';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inject } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';

const ROOT = join(import.meta.dirname, '..');
const MIGRATIONS = join(ROOT, 'prisma', 'migrations');
/** The last migration of feature 002: everything after it is applied on top of old rows. */
const LAST_002_MIGRATION = '20261218140000_payments_and_idempotency';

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
        AND table_name IN ('merchants', 'api_keys', 'payments', 'idempotency_keys',
                           'payment_events', 'fake_provider_operations')
      ORDER BY table_name`;
    expect(rows.map((r) => r.table_name)).toEqual([
      'api_keys',
      'fake_provider_operations',
      'idempotency_keys',
      'merchants',
      'payment_events',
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

  describe('payment state constraints (feature 003)', () => {
    const now = new Date();
    type Fields = Record<string, unknown>;
    const insertWith = async (fields: Fields) => {
      const prisma = app.get(PrismaService);
      const merchant = await prisma.merchant.create({
        data: { name: 'States', email: `states-${randomUUID()}@example.test` },
      });
      return prisma.payment.create({
        data: {
          merchantId: merchant.id,
          amount: 100n,
          currency: 'BRL',
          idempotencyKey: randomUUID(),
          ...fields,
        },
      });
    };

    it.each<[string, Fields]>([
      [
        'authorized',
        { status: 'authorized', authorizedAt: now, providerReference: 'ref' },
      ],
      [
        'captured',
        {
          status: 'captured',
          authorizedAt: now,
          providerReference: 'ref',
          capturedAt: now,
        },
      ],
      [
        'failed',
        { status: 'failed', failureCode: 'card_declined', failedAt: now },
      ],
      ['canceled', { status: 'canceled', canceledAt: now }],
    ])('accepts a consistent %s payment', async (_name, fields) => {
      await expect(insertWith(fields)).resolves.toBeDefined();
    });

    it.each<[string, Fields, RegExp]>([
      [
        'authorized without a reference',
        { status: 'authorized', authorizedAt: now },
        /payments_authorized_fields_check/,
      ],
      [
        'captured without capturedAt',
        { status: 'captured', authorizedAt: now, providerReference: 'ref' },
        /payments_captured_fields_check/,
      ],
      [
        'failed without a code',
        { status: 'failed', failedAt: now },
        /payments_failed_fields_check/,
      ],
      [
        'pending with a failure code',
        { failureCode: 'card_declined', failedAt: now },
        /payments_failed_fields_check/,
      ],
      [
        'canceled without canceledAt',
        { status: 'canceled' },
        /payments_canceled_fields_check/,
      ],
      [
        'an unknown failure code',
        { status: 'failed', failureCode: 'stolen', failedAt: now },
        /payments_failure_code_check/,
      ],
    ])('rejects %s', async (_name, fields, constraint) => {
      await expect(insertWith(fields)).rejects.toThrow(constraint);
    });

    it.each<[string, string, string | null]>([
      ['an unknown operation', 'refund', null],
      ['a declined capture', 'capture', 'card_declined'],
    ])(
      'rejects a provider operation with %s',
      async (_name, operation, declineCode) => {
        await expect(
          app.get(PrismaService).$executeRaw`
          INSERT INTO fake_provider_operations
            (id, idempotency_key, operation, payment_reference, amount, currency, outcome, decline_code)
          VALUES (uuidv7(), ${randomUUID()}, ${operation}, ${randomUUID()}::uuid, 100, 'BRL',
                  ${declineCode ? 'declined' : 'succeeded'}, ${declineCode})`,
        ).rejects.toThrow(/fake_provider_operations_(operation|outcome)_check/);
      },
    );
  });

  describe('created-event backfill (research R9)', () => {
    let dir: string;
    let databaseUrl: string;
    let client: PrismaClient;

    /** Applies the migrations found in `folders` to `databaseUrl`. */
    const deploy = async (folders: string[]) => {
      await rm(join(dir, 'migrations'), { recursive: true, force: true });
      for (const folder of folders) {
        await cp(join(MIGRATIONS, folder), join(dir, 'migrations', folder), {
          recursive: true,
        });
      }
      await cp(
        join(MIGRATIONS, 'migration_lock.toml'),
        join(dir, 'migrations', 'migration_lock.toml'),
      );
      await promisify(execFile)(
        join(ROOT, 'node_modules', '.bin', 'prisma'),
        ['migrate', 'deploy', '--config', join(dir, 'prisma.config.mjs')],
        {
          cwd: ROOT,
          env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: 'true' },
        },
      );
    };

    beforeAll(async () => {
      const name = `backfill_${randomUUID().replaceAll('-', '')}`;
      await app.get(PrismaService).$executeRawUnsafe(`CREATE DATABASE ${name}`);
      const url = new URL(inject('databaseUrl'));
      url.pathname = `/${name}`;
      databaseUrl = url.toString();
      dir = await mkdtemp(join(tmpdir(), 'payments-migrations-'));
      await cp(
        join(ROOT, 'prisma', 'schema.prisma'),
        join(dir, 'schema.prisma'),
      );
      await writeFile(
        join(dir, 'prisma.config.mjs'),
        `export default ${JSON.stringify({
          schema: join(dir, 'schema.prisma'),
          migrations: { path: join(dir, 'migrations') },
          datasource: { url: databaseUrl },
        })};\n`,
      );
      client = new PrismaClient({
        adapter: new PrismaPg({ connectionString: databaseUrl }),
      });
    }, 120_000);
    afterAll(async () => {
      await client?.$disconnect();
      await rm(dir, { recursive: true, force: true });
    });

    it('gives every payment from before feature 003 exactly one created event', async () => {
      const all = (await readdir(MIGRATIONS))
        .filter((f) => /^\d{14}_/.test(f))
        .sort();
      const upTo002 = all.slice(0, all.indexOf(LAST_002_MIGRATION) + 1);
      expect(upTo002.length).toBeGreaterThan(0);
      expect(all.length).toBeGreaterThan(upTo002.length);

      await deploy(upTo002);
      const merchantId = randomUUID();
      await client.$executeRaw`INSERT INTO merchants (id, name, email, updated_at)
        VALUES (${merchantId}::uuid, 'Old', ${`old-${merchantId}@example.test`}, now())`;
      for (const at of [
        '2026-01-01T00:00:00.000Z',
        '2026-02-01T00:00:00.000Z',
      ]) {
        await client.$executeRaw`INSERT INTO payments
            (id, merchant_id, amount, currency, idempotency_key, created_at, updated_at)
          VALUES (uuidv7(), ${merchantId}::uuid, 100, 'BRL', ${randomUUID()}, ${new Date(at)}, now())`;
      }

      await deploy(all);

      const rows = await client.$queryRaw<
        {
          payment_id: string;
          type: string;
          from_status: string | null;
          to_status: string;
          same_time: boolean;
        }[]
      >`SELECT e.payment_id, e.type::text, e.from_status::text, e.to_status::text,
               e.occurred_at = p.created_at AS same_time
        FROM payment_events e JOIN payments p ON p.id = e.payment_id
        ORDER BY e.occurred_at`;
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.payment_id)).size).toBe(2);
      for (const row of rows) {
        expect(row).toMatchObject({
          type: 'created',
          from_status: null,
          to_status: 'pending',
          same_time: true,
        });
      }
    }, 120_000);
  });
});
