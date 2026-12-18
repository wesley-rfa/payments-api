/** How long a stored response is remembered. */
export const TTL_MS = 24 * 60 * 60 * 1000;
/** After this long without completion, an in-progress key may be taken over. */
export const STALE_LOCK_MS = 60 * 1000;

export type IdempotencyState = 'in_progress' | 'completed';

/** What a request that does not own the key learns about it. */
export interface IdempotencyRecordView {
  id: string;
  fingerprint: string;
  state: IdempotencyState;
  responseStatus: number | null;
  /** The stored JSON body as text, or null (204). */
  responseBody: string | null;
}

export type ClaimResult =
  { owned: true; id: string; token: string } | { owned: false };

/**
 * Port for the idempotency records (research R2, R4, R9). `scope` identifies
 * the caller (`merchant:<id>` or `operator`), so keys never collide between
 * callers.
 */
export abstract class IdempotencyStore {
  /**
   * Owns the key when it is new, expired or stuck (in progress for longer than
   * STALE_LOCK_MS); the record then starts over with a new lock token.
   */
  abstract claim(
    scope: string,
    key: string,
    fingerprint: string,
  ): Promise<ClaimResult>;

  abstract find(
    scope: string,
    key: string,
  ): Promise<IdempotencyRecordView | null>;

  /** Stores the response; false when the token no longer owns the record. */
  abstract complete(
    id: string,
    token: string,
    status: number,
    body: string | null,
  ): Promise<boolean>;

  /** Deletes the record so the next request runs again; no-op with an old token. */
  abstract release(id: string, token: string): Promise<void>;

  /** Deletes up to `batchSize` expired records; returns how many. */
  abstract purgeExpired(batchSize: number): Promise<number>;
}
