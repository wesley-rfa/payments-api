import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import { type Page, toPage } from '../../../shared/pagination/cursor.js';
import { generateApiKey } from '../domain/api-key-secret.js';
import { type ApiKey, isActive } from '../domain/api-key.js';
import { ApiKeyRepository } from '../domain/ports.js';

export interface CreatedApiKey {
  apiKey: ApiKey;
  /** The full key value: returned once, never stored. */
  keyValue: string;
}

/**
 * A merchant's key management. Every change runs under the merchant lock, so
 * concurrent requests cannot leave a merchant without an active key or
 * rotate one key twice.
 */
@Injectable()
export class ManageApiKeys {
  constructor(private readonly keys: ApiKeyRepository) {}

  /** Newest first; `beforeId` is the decoded cursor of the previous page. */
  async list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Page<ApiKey>> {
    // One extra row tells whether a next page exists.
    const rows = await this.keys.list(merchantId, beforeId, limit + 1);
    return toPage(rows, limit);
  }

  async create(merchantId: string): Promise<CreatedApiKey> {
    const { value, prefix, hash, hint } = generateApiKey();
    const apiKey = await this.keys.withMerchantLock(merchantId, (tx) =>
      tx.insertKey({ prefix, hash, hint }),
    );
    return { apiKey, keyValue: value };
  }

  /** Revokes an active key and creates its replacement in one step. */
  async rotate(merchantId: string, keyId: string): Promise<CreatedApiKey> {
    const { value, prefix, hash, hint } = generateApiKey();
    const apiKey = await this.keys.withMerchantLock(merchantId, async (tx) => {
      const key = await tx.findKey(keyId);
      if (!key) throw new AppException('RESOURCE_NOT_FOUND');
      if (!isActive(key)) throw new AppException('API_KEY_REVOKED');
      await tx.revokeKey(key.id, new Date());
      return tx.insertKey({ prefix, hash, hint });
    });
    return { apiKey, keyValue: value };
  }

  /** Idempotent; refuses to revoke the merchant's last active key. */
  async revoke(merchantId: string, keyId: string): Promise<void> {
    await this.keys.withMerchantLock(merchantId, async (tx) => {
      const key = await tx.findKey(keyId);
      if (!key) throw new AppException('RESOURCE_NOT_FOUND');
      if (!isActive(key)) return;
      if ((await tx.countActiveKeys()) <= 1) {
        throw new AppException('LAST_ACTIVE_KEY');
      }
      await tx.revokeKey(key.id, new Date());
    });
  }
}
