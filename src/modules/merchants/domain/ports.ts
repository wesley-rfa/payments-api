import type { ApiKey, NewApiKey, StoredApiKey } from './api-key.js';
import type { Merchant } from './merchant.js';

/** Operations on one merchant's keys while that merchant is locked. */
export interface MerchantKeysTransaction {
  /** The key with this id, only if it belongs to the locked merchant. */
  findKey(id: string): Promise<ApiKey | null>;
  countActiveKeys(): Promise<number>;
  insertKey(key: NewApiKey): Promise<ApiKey>;
  revokeKey(id: string, at: Date): Promise<ApiKey>;
}

export abstract class MerchantRepository {
  /** Creates the merchant and its first key atomically. */
  abstract createWithKey(
    merchant: { name: string; email: string },
    key: NewApiKey,
  ): Promise<{ merchant: Merchant; apiKey: ApiKey }>;

  abstract findById(id: string): Promise<Merchant | null>;
}

export abstract class ApiKeyRepository {
  abstract findByPrefix(prefix: string): Promise<StoredApiKey | null>;

  /** One merchant's keys, newest first, strictly older than `beforeId`. */
  abstract list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<ApiKey[]>;

  /** Records a use, at most once per resolution window (no-op otherwise). */
  abstract touchLastUsed(id: string): Promise<void>;

  /**
   * Runs `work` in one transaction with the merchant row locked, so key
   * changes of the same merchant run one at a time.
   */
  abstract withMerchantLock<T>(
    merchantId: string,
    work: (tx: MerchantKeysTransaction) => Promise<T>,
  ): Promise<T>;
}
