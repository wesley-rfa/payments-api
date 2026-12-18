import type { ApiKey } from '../domain/api-key.js';
import type { Merchant } from '../domain/merchant.js';

export interface MerchantView {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export interface ApiKeyView {
  id: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

/** Returned only when a key is created: the one time its value is shown. */
export interface CreatedApiKeyView extends ApiKeyView {
  key: string;
}

export const toMerchantView = (merchant: Merchant): MerchantView => ({
  id: merchant.id,
  name: merchant.name,
  email: merchant.email,
  createdAt: merchant.createdAt.toISOString(),
});

/** Never includes the prefix column, hash or merchant id. */
export const toApiKeyView = (key: ApiKey): ApiKeyView => ({
  id: key.id,
  hint: key.hint,
  createdAt: key.createdAt.toISOString(),
  lastUsedAt: key.lastUsedAt?.toISOString() ?? null,
  revokedAt: key.revokedAt?.toISOString() ?? null,
});

export const toCreatedApiKeyView = (
  key: ApiKey,
  value: string,
): CreatedApiKeyView => ({ ...toApiKeyView(key), key: value });

/**
 * The copy of a response stored for idempotent replays: the new key's secret
 * is withheld (`key: null`), because only hashes of keys may be stored
 * (constitution VI). Works on both shapes that carry a new key.
 */
export function withoutSecret(body: unknown): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const record = body as Record<string, unknown>;
  if ('key' in record) return { ...record, key: null };
  if (typeof record.apiKey === 'object' && record.apiKey !== null) {
    return { ...record, apiKey: { ...record.apiKey, key: null } };
  }
  return body;
}
