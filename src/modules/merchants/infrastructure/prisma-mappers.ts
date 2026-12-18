import type {
  ApiKey as ApiKeyRow,
  Merchant as MerchantRow,
} from '../../../generated/prisma/client.js';
import type { ApiKey, NewApiKey, StoredApiKey } from '../domain/api-key.js';
import type { Merchant } from '../domain/merchant.js';

/** Prisma's Bytes type wants a Uint8Array over a plain ArrayBuffer. */
export const toKeyData = (key: NewApiKey) => ({
  prefix: key.prefix,
  hint: key.hint,
  hash: new Uint8Array(key.hash),
});

export const toMerchant = (row: MerchantRow): Merchant => ({
  id: row.id,
  name: row.name,
  email: row.email,
  createdAt: row.createdAt,
});

export const toApiKey = (row: ApiKeyRow): ApiKey => ({
  id: row.id,
  merchantId: row.merchantId,
  prefix: row.prefix,
  hint: row.hint,
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
  revokedAt: row.revokedAt,
});

export const toStoredApiKey = (row: ApiKeyRow): StoredApiKey => ({
  ...toApiKey(row),
  hash: Buffer.from(row.hash),
});

/**
 * True when `error` is a unique violation of the named index. With driver
 * adapters, Prisma's P2002 has no `meta.target`; the index name is in
 * `meta.driverAdapterError.cause.constraint.index`.
 */
export function isUniqueViolation(error: unknown, index: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: {
      driverAdapterError?: { cause?: { constraint?: { index?: unknown } } };
    };
  };
  return (
    code === 'P2002' &&
    meta?.driverAdapterError?.cause?.constraint?.index === index
  );
}
