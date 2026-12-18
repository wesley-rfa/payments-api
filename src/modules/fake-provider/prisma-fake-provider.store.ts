import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfigService } from '../../config/app-config.service.js';
import {
  type FakeProviderOperation,
  type Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import {
  FakeProviderStore,
  type NewOperation,
  type Operation,
  type OperationRecord,
} from './fake-provider.store.js';

const toRecord = (row: FakeProviderOperation): OperationRecord => ({
  id: row.id,
  idempotencyKey: row.idempotencyKey,
  operation: row.operation as Operation,
  paymentReference: row.paymentReference,
  amount: Number(row.amount),
  currency: row.currency,
  paymentMethod: row.paymentMethod,
  outcome: row.outcome as OperationRecord['outcome'],
  declineCode: row.declineCode,
});

/** Queries on the pool or inside one transaction. */
class Queries extends FakeProviderStore {
  constructor(protected readonly db: PrismaClient | Prisma.TransactionClient) {
    super();
  }

  exclusive<T>(
    _paymentReference: string,
    work: (store: FakeProviderStore) => Promise<T>,
  ): Promise<T> {
    // Already inside the payment's transaction.
    return work(this);
  }

  async findByKey(idempotencyKey: string): Promise<OperationRecord | null> {
    const row = await this.db.fakeProviderOperation.findUnique({
      where: { idempotencyKey },
    });
    return row ? toRecord(row) : null;
  }

  async findForPayment(
    paymentReference: string,
    operation: Operation,
  ): Promise<OperationRecord | null> {
    const row = await this.db.fakeProviderOperation.findFirst({
      where: { paymentReference, operation },
      orderBy: { id: 'asc' },
    });
    return row ? toRecord(row) : null;
  }

  async refundedTotal(paymentReference: string): Promise<number> {
    const total = await this.db.fakeProviderOperation.aggregate({
      where: { paymentReference, operation: 'refund', outcome: 'succeeded' },
      _sum: { amount: true },
    });
    return Number(total._sum.amount ?? 0n);
  }

  async record(
    operation: NewOperation,
  ): Promise<{ record: OperationRecord; inserted: boolean }> {
    // One statement decides which concurrent call records the key.
    const inserted = await this.db.$executeRaw`
      INSERT INTO fake_provider_operations
        (id, idempotency_key, operation, payment_reference, amount, currency,
         payment_method, outcome, decline_code)
      VALUES (uuidv7(), ${operation.idempotencyKey}, ${operation.operation},
              ${operation.paymentReference}::uuid, ${operation.amount}, ${operation.currency},
              ${operation.paymentMethod}, ${operation.outcome}, ${operation.declineCode})
      ON CONFLICT (idempotency_key) DO NOTHING`;
    const row = await this.db.fakeProviderOperation.findUniqueOrThrow({
      where: { idempotencyKey: operation.idempotencyKey },
    });
    return { record: toRecord(row), inserted: inserted === 1 };
  }
}

/**
 * The provider's memory on its own connection pool (research R2): it writes
 * while a payment transition holds one of the payments pool's connections, so
 * sharing that pool would deadlock it under load. A real provider is a
 * separate system and never shares our pool either.
 */
@Injectable()
export class PrismaFakeProviderStore
  extends Queries
  implements OnApplicationShutdown
{
  constructor(config: AppConfigService) {
    super(
      new PrismaClient({
        adapter: new PrismaPg({
          connectionString: config.get('DATABASE_URL'),
          max: 5,
          connectionTimeoutMillis: 2_000,
          query_timeout: 10_000,
          statement_timeout: 10_000,
          keepAlive: true,
        }),
      }),
    );
  }

  private get client(): PrismaClient {
    return this.db as PrismaClient;
  }

  override exclusive<T>(
    paymentReference: string,
    work: (store: FakeProviderStore) => Promise<T>,
  ): Promise<T> {
    return this.client.$transaction(
      async (tx) => {
        // Transaction-scoped lock per payment, released on commit.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${paymentReference}, 0))`;
        return work(new Queries(tx));
      },
      { maxWait: 2_000, timeout: 10_000 },
    );
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.$disconnect();
  }
}
