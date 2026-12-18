import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { ApiKey, NewApiKey, StoredApiKey } from '../domain/api-key.js';
import {
  ApiKeyRepository,
  type MerchantKeysTransaction,
} from '../domain/ports.js';
import { toApiKey, toKeyData, toStoredApiKey } from './prisma-mappers.js';

/** Waits for the merchant lock at most this long, and runs at most this long. */
export const KEY_TRANSACTION_OPTIONS = { maxWait: 5_000, timeout: 10_000 };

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

  withMerchantLock<T>(
    merchantId: string,
    work: (tx: MerchantKeysTransaction) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      // Row lock on the parent: key changes of one merchant run one at a time,
      // so "at least one active key" is checked and kept atomically.
      await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR UPDATE`;
      return work(scopedKeys(tx, merchantId));
    }, KEY_TRANSACTION_OPTIONS);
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
