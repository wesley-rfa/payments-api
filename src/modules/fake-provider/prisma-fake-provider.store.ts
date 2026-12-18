import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfigService } from '../../config/app-config.service.js';
import {
  PrismaClient,
  type FakeProviderOperation,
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

/**
 * The provider's memory on its own connection pool (research R2): it writes
 * while a payment transition holds one of the payments pool's connections, so
 * sharing that pool would deadlock it under load. A real provider is a
 * separate system and never shares our pool either.
 */
@Injectable()
export class PrismaFakeProviderStore
  extends FakeProviderStore
  implements OnApplicationShutdown
{
  private readonly prisma: PrismaClient;

  constructor(config: AppConfigService) {
    super();
    this.prisma = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL'),
        max: 5,
        connectionTimeoutMillis: 2_000,
        query_timeout: 10_000,
        statement_timeout: 10_000,
        keepAlive: true,
      }),
    });
  }

  async findByKey(idempotencyKey: string): Promise<OperationRecord | null> {
    const row = await this.prisma.fakeProviderOperation.findUnique({
      where: { idempotencyKey },
    });
    return row ? toRecord(row) : null;
  }

  async findForPayment(
    paymentReference: string,
    operation: Operation,
  ): Promise<OperationRecord | null> {
    const row = await this.prisma.fakeProviderOperation.findFirst({
      where: { paymentReference, operation },
      orderBy: { id: 'asc' },
    });
    return row ? toRecord(row) : null;
  }

  async record(
    operation: NewOperation,
  ): Promise<{ record: OperationRecord; inserted: boolean }> {
    // One statement decides which concurrent call records the key.
    const inserted = await this.prisma.$executeRaw`
      INSERT INTO fake_provider_operations
        (id, idempotency_key, operation, payment_reference, amount, currency,
         payment_method, outcome, decline_code)
      VALUES (uuidv7(), ${operation.idempotencyKey}, ${operation.operation},
              ${operation.paymentReference}::uuid, ${operation.amount}, ${operation.currency},
              ${operation.paymentMethod}, ${operation.outcome}, ${operation.declineCode})
      ON CONFLICT (idempotency_key) DO NOTHING`;
    const row = await this.prisma.fakeProviderOperation.findUniqueOrThrow({
      where: { idempotencyKey: operation.idempotencyKey },
    });
    return { record: toRecord(row), inserted: inserted === 1 };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.prisma.$disconnect();
  }
}
