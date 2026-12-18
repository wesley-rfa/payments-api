import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import {
  clientFor,
  createDatabase,
  deployMigrations,
  migrationFolders,
} from './support/databases.js';

/** The last migration of feature 002: everything after it is applied on top of old rows. */
const LAST_002_MIGRATION = '20261218140000_payments_and_idempotency';
/** The last migration of feature 003. */
const LAST_003_MIGRATION = '20261218200000_fake_provider_payment_index';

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
                           'payment_events', 'fake_provider_operations', 'outbox_events', 'refunds',
                           'processed_events', 'payment_summary_entries',
                           'webhook_endpoints', 'webhook_deliveries')
      ORDER BY table_name`;
    expect(rows.map((r) => r.table_name)).toEqual([
      'api_keys',
      'fake_provider_operations',
      'idempotency_keys',
      'merchants',
      'outbox_events',
      'payment_events',
      'payment_summary_entries',
      'payments',
      'processed_events',
      'refunds',
      'webhook_deliveries',
      'webhook_endpoints',
    ]);
  });

  describe('webhook constraints (feature 005)', () => {
    const merchantId = async () =>
      (
        await app.get(PrismaService).merchant.create({
          data: { name: 'Hooks', email: `hooks-${randomUUID()}@example.test` },
        })
      ).id;
    const insertEndpoint = async (fields: Record<string, unknown> = {}) => {
      const row = {
        id: randomUUID(),
        eventTypes: ['*'],
        status: 'enabled',
        secret: 'v1.a.b.c',
        deleted: false,
        ...fields,
      };
      await app.get(PrismaService).$executeRaw`
        INSERT INTO webhook_endpoints (id, merchant_id, url, event_types, status, secret_ciphertext,
                                       updated_at, deleted_at)
        VALUES (${row.id}::uuid, ${await merchantId()}::uuid, 'https://shop.example/hooks',
                ${row.eventTypes}::text[], ${row.status}, ${row.secret}, now(),
                CASE WHEN ${row.deleted} THEN now() END)`;
      return row.id;
    };
    const insertDelivery = async (fields: Record<string, unknown> = {}) => {
      const endpointId = await insertEndpoint();
      const row = {
        status: 'pending',
        attempts: 0,
        code: null as number | null,
        delivered: false,
        locked: false,
        token: null as string | null,
        ...fields,
      };
      return app.get(PrismaService).$executeRaw`
        INSERT INTO webhook_deliveries (id, endpoint_id, merchant_id, event_id, event_type, body,
                                        status, attempts, last_status_code, delivered_at,
                                        locked_until, lease_token, updated_at)
        SELECT ${randomUUID()}::uuid, id, merchant_id, ${randomUUID()}::uuid, 'payment.created', '{}',
               ${row.status}, ${row.attempts}::int, ${row.code}::int,
               CASE WHEN ${row.delivered} THEN now() END,
               CASE WHEN ${row.locked} THEN now() END, ${row.token}::uuid, now()
        FROM webhook_endpoints WHERE id = ${endpointId}::uuid`;
    };

    it('accepts valid endpoints and deliveries', async () => {
      await expect(insertEndpoint()).resolves.toBeDefined();
      await expect(
        insertEndpoint({ eventTypes: ['payment.created', 'payment.captured'] }),
      ).resolves.toBeDefined();
      await expect(
        insertEndpoint({
          eventTypes: [
            'payment.created',
            'payment.authorized',
            'payment.failed',
            'payment.captured',
            'payment.canceled',
            'payment.refunded',
            'refund.created',
            'refund.succeeded',
            'refund.failed',
          ],
        }),
      ).resolves.toBeDefined();
      await expect(
        insertEndpoint({ deleted: true, secret: '' }),
      ).resolves.toBeDefined();
      await expect(insertDelivery()).resolves.toBe(1);
      await expect(
        insertDelivery({ status: 'delivered', delivered: true, code: 204 }),
      ).resolves.toBe(1);
      await expect(
        insertDelivery({ locked: true, token: randomUUID() }),
      ).resolves.toBe(1);
    });

    it.each([
      [{ status: 'paused' }, 'webhook_endpoints_status_check'],
      [{ eventTypes: [] }, 'webhook_endpoints_event_types_check'],
      [
        { eventTypes: ['*', 'payment.created'] },
        'webhook_endpoints_event_types_check',
      ],
      [
        { eventTypes: ['payment.chargeback'] },
        'webhook_endpoints_event_types_check',
      ],
      [
        { eventTypes: ['payment.created', 'payment.created'] },
        'webhook_endpoints_event_types_check',
      ],
      [{ secret: 'plain-secret' }, 'webhook_endpoints_secret_check'],
      [{ deleted: true }, 'webhook_endpoints_secret_check'],
    ])('rejects the endpoint %o', async (fields, check) => {
      await expect(insertEndpoint(fields)).rejects.toThrow(new RegExp(check));
    });

    it.each([
      [{ status: 'sent' }, 'webhook_deliveries_status_check'],
      [{ attempts: -1 }, 'webhook_deliveries_attempts_check'],
      [{ code: 99 }, 'webhook_deliveries_last_status_code_check'],
      [{ status: 'delivered' }, 'webhook_deliveries_delivered_check'],
      [{ delivered: true }, 'webhook_deliveries_delivered_check'],
      [{ locked: true }, 'webhook_deliveries_lease_check'],
    ])('rejects the delivery %o', async (fields, check) => {
      await expect(insertDelivery(fields)).rejects.toThrow(new RegExp(check));
    });
  });

  describe('outbox and summary constraints (feature 004)', () => {
    const insertOutbox = async (fields: Record<string, unknown> = {}) => {
      const prisma = app.get(PrismaService);
      const merchant = await prisma.merchant.create({
        data: { name: 'Outbox', email: `outbox-${randomUUID()}@example.test` },
      });
      const row = {
        type: 'payment.created',
        schema_version: 1,
        sequence: 1,
        attempts: 0,
        ...fields,
      };
      return prisma.$executeRaw`
        INSERT INTO outbox_events (id, type, schema_version, aggregate_type, aggregate_id,
                                   merchant_id, sequence, payload, occurred_at, attempts)
        VALUES (${randomUUID()}::uuid, ${row.type}, ${row.schema_version}::smallint, 'payment',
                ${randomUUID()}::uuid, ${merchant.id}::uuid, ${row.sequence}::int, '{}'::jsonb,
                now(), ${row.attempts}::int)`;
    };

    it('accepts a valid outbox row', async () => {
      await expect(insertOutbox()).resolves.toBe(1);
      await expect(
        insertOutbox({ type: 'refund.partially_settled' }),
      ).resolves.toBe(1);
    });

    it.each([
      [{ type: 'Payment.Created' }, 'outbox_events_type_check'],
      [{ type: 'created' }, 'outbox_events_type_check'],
      [{ schema_version: 0 }, 'outbox_events_schema_version_check'],
      [{ sequence: 0 }, 'outbox_events_sequence_check'],
      [{ attempts: -1 }, 'outbox_events_attempts_check'],
    ])('rejects the outbox row %o', async (fields, check) => {
      await expect(insertOutbox(fields)).rejects.toThrow(new RegExp(check));
    });

    it.each([
      [{ currency: 'JPY' }, 'payment_summary_entries_currency_check'],
      [{ amount: 0 }, 'payment_summary_entries_amount_check'],
      [{ sequence: 0 }, 'payment_summary_entries_sequence_check'],
    ])('rejects the summary entry %o', async (fields, check) => {
      const row = { currency: 'BRL', amount: 100, sequence: 1, ...fields };
      await expect(
        app.get(PrismaService).$executeRaw`
          INSERT INTO payment_summary_entries
            (payment_id, merchant_id, currency, amount, status, sequence, updated_at)
          VALUES (${randomUUID()}::uuid, ${randomUUID()}::uuid, ${row.currency},
                  ${row.amount}::bigint, 'pending', ${row.sequence}::int, now())`,
      ).rejects.toThrow(new RegExp(check));
    });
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
      ['an unknown operation', 'chargeback', null],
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

  describe('refund constraints (feature 006)', () => {
    const now = new Date();
    type Fields = Record<string, unknown>;
    const capturedPayment = async (fields: Fields = {}) => {
      const prisma = app.get(PrismaService);
      const merchant = await prisma.merchant.create({
        data: {
          name: 'Refunds',
          email: `refunds-${randomUUID()}@example.test`,
        },
      });
      return prisma.payment.create({
        data: {
          merchantId: merchant.id,
          amount: 100n,
          currency: 'BRL',
          idempotencyKey: randomUUID(),
          status: 'captured',
          authorizedAt: now,
          providerReference: 'ref',
          capturedAt: now,
          ...fields,
        },
      });
    };
    const insertRefund = async (fields: Fields = {}) => {
      const payment = await capturedPayment();
      return app.get(PrismaService).refund.create({
        data: {
          paymentId: payment.id,
          merchantId: payment.merchantId,
          amount: 10n,
          currency: 'BRL',
          status: 'pending',
          idempotencyKey: randomUUID(),
          ...fields,
        },
      });
    };

    it.each<[string, Fields]>([
      ['partially refunded', { refundedAmount: 40n }],
      [
        'refunded',
        { status: 'refunded', refundedAmount: 100n, refundedAt: now },
      ],
    ])('accepts a consistent %s payment', async (_name, fields) => {
      await expect(capturedPayment(fields)).resolves.toBeDefined();
    });

    it.each<[string, Fields, RegExp]>([
      [
        'more refunded than the amount',
        { refundedAmount: 101n },
        /payments_refunded_amount_check/,
      ],
      [
        'refunded short of the amount',
        { status: 'refunded', refundedAmount: 99n, refundedAt: now },
        /payments_refunded_fields_check/,
      ],
      [
        'refunded without refundedAt',
        { status: 'refunded', refundedAmount: 100n },
        /payments_refunded_at_check/,
      ],
      [
        'captured but fully refunded',
        { refundedAmount: 100n },
        /payments_refunded_fields_check/,
      ],
      [
        'refundedAt on a captured payment',
        { refundedAt: now },
        /payments_refunded_at_check/,
      ],
      [
        'refunded without capturedAt',
        {
          status: 'refunded',
          refundedAmount: 100n,
          refundedAt: now,
          capturedAt: null,
        },
        /payments_captured_fields_check/,
      ],
      [
        'a refunded amount on a canceled payment',
        { status: 'canceled', canceledAt: now, refundedAmount: 1n },
        /payments_refunded_status_check/,
      ],
    ])('rejects a payment with %s', async (_name, fields, constraint) => {
      await expect(capturedPayment(fields)).rejects.toThrow(constraint);
    });

    it.each<[string, Fields]>([
      ['pending', {}],
      [
        'succeeded',
        { status: 'succeeded', succeededAt: now, reason: 'duplicate' },
      ],
      [
        'failed',
        { status: 'failed', failureCode: 'refund_declined', failedAt: now },
      ],
      ['leased', { lockedUntil: now, leaseToken: randomUUID() }],
    ])('accepts a consistent %s refund', async (_name, fields) => {
      await expect(insertRefund(fields)).resolves.toBeDefined();
    });

    it.each<[string, Fields, RegExp]>([
      ['a zero amount', { amount: 0n }, /refunds_amount_check/],
      ['an unknown status', { status: 'reversed' }, /refunds_status_check/],
      ['an unknown reason', { reason: 'other' }, /refunds_reason_check/],
      [
        'failed without a code',
        { status: 'failed', failedAt: now },
        /refunds_failed_fields_check/,
      ],
      [
        'an unknown failure code',
        { status: 'failed', failureCode: 'lost', failedAt: now },
        /refunds_failure_code_check/,
      ],
      [
        'succeeded without succeededAt',
        { status: 'succeeded' },
        /refunds_succeeded_fields_check/,
      ],
      ['a lease without a token', { lockedUntil: now }, /refunds_lease_check/],
      ['an unknown currency', { currency: 'JPY' }, /refunds_currency_check/],
    ])('rejects a refund with %s', async (_name, fields, constraint) => {
      await expect(insertRefund(fields)).rejects.toThrow(constraint);
    });

    it('accepts a refunded history entry only with its refund and amount', async () => {
      const prisma = app.get(PrismaService);
      const refund = await insertRefund({
        status: 'succeeded',
        succeededAt: now,
      });
      const entry = (fields: Fields) =>
        prisma.paymentEvent.create({
          data: {
            paymentId: refund.paymentId,
            merchantId: refund.merchantId,
            type: 'refunded',
            fromStatus: 'captured',
            toStatus: 'captured',
            sequence: 10 + Math.floor(Math.random() * 1000),
            ...fields,
          },
        });
      await expect(
        entry({ refundId: refund.id, amount: 10n }),
      ).resolves.toBeDefined();
      await expect(entry({ refundId: refund.id })).rejects.toThrow(
        /payment_events_refund_fields_check/,
      );
      await expect(
        entry({ refundId: refund.id, amount: 10n, fromStatus: 'authorized' }),
      ).rejects.toThrow(/payment_events_refunded_transition_check/);
    });

    it('accepts refund operations at the provider, declined included', async () => {
      await expect(
        app.get(PrismaService).$executeRaw`
          INSERT INTO fake_provider_operations
            (id, idempotency_key, operation, payment_reference, amount, currency, outcome, decline_code)
          VALUES (uuidv7(), ${randomUUID()}, 'refund', ${randomUUID()}::uuid, 100, 'BRL', 'declined', 'refund_declined')`,
      ).resolves.toBe(1);
    });
  });

  describe('created-event backfill (research R9)', () => {
    let databaseUrl: string;
    let client: PrismaClient;

    beforeAll(async () => {
      databaseUrl = await createDatabase('backfill');
      client = clientFor(databaseUrl);
    }, 120_000);
    afterAll(() => client?.$disconnect());

    it('gives every payment from before feature 003 exactly one created event', async () => {
      const all = await migrationFolders();
      const upTo002 = all.slice(0, all.indexOf(LAST_002_MIGRATION) + 1);
      expect(upTo002.length).toBeGreaterThan(0);
      expect(all.length).toBeGreaterThan(upTo002.length);

      await deployMigrations(databaseUrl, upTo002);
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

      await deployMigrations(databaseUrl, all);

      const rows = await client.$queryRaw<
        {
          payment_id: string;
          type: string;
          from_status: string | null;
          to_status: string;
          same_time: boolean;
          sequence: number;
        }[]
      >`SELECT e.payment_id, e.type::text, e.from_status::text, e.to_status::text,
               e.occurred_at = p.created_at AS same_time, e.sequence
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
          sequence: 1,
        });
      }
    }, 120_000);
  });

  describe('history sequence backfill (feature 004, research R2)', () => {
    let databaseUrl: string;
    let client: PrismaClient;

    beforeAll(async () => {
      databaseUrl = await createDatabase('sequence');
      client = clientFor(databaseUrl);
    }, 120_000);
    afterAll(() => client?.$disconnect());

    it('numbers existing history 1..n per payment, created first', async () => {
      const all = await migrationFolders();
      const upTo003 = all.slice(0, all.indexOf(LAST_003_MIGRATION) + 1);
      expect(all.length).toBeGreaterThan(upTo003.length);
      await deployMigrations(databaseUrl, upTo003);

      const merchantId = randomUUID();
      await client.$executeRaw`INSERT INTO merchants (id, name, email, updated_at)
        VALUES (${merchantId}::uuid, 'Old', ${`seq-${merchantId}@example.test`}, now())`;
      const captured = randomUUID();
      const pending = randomUUID();
      const t = (iso: string) => new Date(`2026-03-01T00:00:0${iso}.000Z`);
      await client.$executeRaw`INSERT INTO payments
          (id, merchant_id, amount, currency, status, idempotency_key, payment_method,
           provider_reference, authorized_at, captured_at, updated_at)
        VALUES (${captured}::uuid, ${merchantId}::uuid, 100, 'BRL', 'captured', ${randomUUID()},
                'pm_test_success', 'ref', ${t('1')}, ${t('2')}, now()),
               (${pending}::uuid, ${merchantId}::uuid, 200, 'USD', 'pending', ${randomUUID()},
                NULL, NULL, NULL, NULL, now())`;
      // Ids inserted out of time order: the backfill must order by type and time.
      const history: [string, string, string | null, string, string][] = [
        [captured, 'captured', 'authorized', 'captured', '2'],
        [captured, 'authorized', 'pending', 'authorized', '1'],
        [captured, 'created', null, 'pending', '1'],
        [pending, 'created', null, 'pending', '3'],
      ];
      for (const [paymentId, type, from, to, at] of history) {
        await client.$executeRawUnsafe(
          `INSERT INTO payment_events (id, payment_id, merchant_id, type, from_status, to_status, occurred_at)
           VALUES (uuidv7(), $1::uuid, $2::uuid, $3::payment_event_type, $4::payment_status,
                   $5::payment_status, $6)`,
          paymentId,
          merchantId,
          type,
          from,
          to,
          t(at),
        );
      }

      await deployMigrations(databaseUrl, all);

      const rows = await client.$queryRaw<
        { payment_id: string; type: string; sequence: number }[]
      >`SELECT payment_id, type::text, sequence FROM payment_events
        ORDER BY payment_id, sequence`;
      expect(
        rows
          .filter((r) => r.payment_id === captured)
          .map((r) => [r.type, r.sequence]),
      ).toEqual([
        ['created', 1],
        ['authorized', 2],
        ['captured', 3],
      ]);
      expect(
        rows
          .filter((r) => r.payment_id === pending)
          .map((r) => [r.type, r.sequence]),
      ).toEqual([['created', 1]]);
    }, 120_000);
  });
});
