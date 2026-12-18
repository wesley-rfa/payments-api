import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { ApiKey, NewApiKey, StoredApiKey } from '../domain/api-key.js';
import {
  ApiKeyRepository,
  type MerchantKeysTransaction,
} from '../domain/ports.js';
import { toApiKey, toKeyData, toStoredApiKey } from './prisma-mappers.js';

/**
 * - maxWait: how long to wait for a pool connection to start the transaction.
 * - timeout: how long the whole transaction may run.
 * - lockTimeoutMs: how long to wait for the merchant row lock (Postgres
 *   `lock_timeout`), so a stuck lock fails fast with 503 instead of a 500.
 */
export const KEY_TRANSACTION_OPTIONS = {
  maxWait: 5_000,
  timeout: 10_000,
  lockTimeoutMs: 5_000,
};

/** Postgres lock_timeout, statement_timeout; Prisma transaction timeouts. */
const BUSY_POSTGRES_CODES = new Set(['55P03', '57014']);
const BUSY_PRISMA_CODES = new Set(['P2024', 'P2028']);

/** True when the database gave up waiting (lock, statement or transaction). */
export function isBusyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const pgCode = meta?.driverAdapterError?.cause?.originalCode;
  return (
    (typeof code === 'string' && BUSY_PRISMA_CODES.has(code)) ||
    (typeof pgCode === 'string' && BUSY_POSTGRES_CODES.has(pgCode))
  );
}

@Injectable()
export class PrismaApiKeyRepository extends ApiKeyRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findByPrefix(prefix: string): Promise<StoredApiKey | null> {
    const row = await this.prisma.apiKey.findUnique({ where: { prefix } });
    return row ? toStoredApiKey(row) : null;
  }

  async list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<ApiKey[]> {
    // UUID v7 ids sort by creation time, so this is keyset pagination.
    const rows = await this.prisma.apiKey.findMany({
      where: { merchantId, ...(beforeId ? { id: { lt: beforeId } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
    });
    return rows.map(toApiKey);
  }

  async touchLastUsed(id: string): Promise<void> {
    // The condition makes concurrent instances write at most once per minute.
    await this.prisma.$executeRaw`
      UPDATE api_keys SET last_used_at = now()
      WHERE id = ${id}::uuid
        AND (last_used_at IS NULL OR last_used_at < now() - interval '60 seconds')`;
  }

  async withMerchantLock<T>(
    merchantId: string,
    work: (tx: MerchantKeysTransaction) => Promise<T>,
  ): Promise<T> {
    const { maxWait, timeout, lockTimeoutMs } = KEY_TRANSACTION_OPTIONS;
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          // Transaction-local, like SET LOCAL, but with a bound parameter.
          await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`;
          // Row lock on the parent: key changes of one merchant run one at a
          // time, so "at least one active key" is checked and kept atomically.
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR UPDATE`;
          return work(scopedKeys(tx, merchantId));
        },
        { maxWait, timeout },
      );
    } catch (error) {
      if (isBusyError(error)) {
        throw new AppException(
          'SERVICE_UNAVAILABLE',
          {},
          { cause: error, retryAfterSeconds: 1 },
        );
      }
      throw error;
    }
  }
}

/** Every query is scoped by merchant: another merchant's key is "not found". */
function scopedKeys(
  tx: Prisma.TransactionClient,
  merchantId: string,
): MerchantKeysTransaction {
  return {
    async findKey(id) {
      const row = await tx.apiKey.findFirst({ where: { id, merchantId } });
      return row ? toApiKey(row) : null;
    },
    countActiveKeys: () =>
      tx.apiKey.count({ where: { merchantId, revokedAt: null } }),
    async insertKey(key: NewApiKey) {
      return toApiKey(
        await tx.apiKey.create({ data: { ...toKeyData(key), merchantId } }),
      );
    },
    async revokeKey(id, at) {
      await tx.apiKey.updateMany({
        where: { id, merchantId, revokedAt: null },
        data: { revokedAt: at },
      });
      return toApiKey(
        await tx.apiKey.findFirstOrThrow({ where: { id, merchantId } }),
      );
    },
  };
}
