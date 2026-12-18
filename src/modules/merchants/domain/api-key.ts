export interface ApiKey {
  id: string;
  merchantId: string;
  prefix: string;
  hint: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** An API key together with its stored hash; never leaves the application layer. */
export interface StoredApiKey extends ApiKey {
  hash: Buffer;
}

/** What is persisted for a new key: never the key value itself. */
export interface NewApiKey {
  prefix: string;
  hash: Buffer;
  hint: string;
}

/** A key is active until it is revoked; revocation is final. */
export const isActive = (key: Pick<ApiKey, 'revokedAt'>): boolean =>
  key.revokedAt === null;

/** How often the last-use time may be written for one key. */
export const LAST_USED_RESOLUTION_MS = 60_000;

export const needsLastUsedUpdate = (
  key: Pick<ApiKey, 'lastUsedAt'>,
  now: Date,
): boolean =>
  key.lastUsedAt === null ||
  now.getTime() - key.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS;
