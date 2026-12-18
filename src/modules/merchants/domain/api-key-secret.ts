import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * API key format: `sk_test_<prefix>_<secret>`.
 * - prefix: 6 random bytes as 12 lower-case hex characters. Not secret: it
 *   appears in the hint and is used to find the key.
 * - secret: 32 random bytes (256 bits) as 43 base64url characters.
 */
export const API_KEY_PATTERN = /^sk_test_([0-9a-f]{12})_[A-Za-z0-9_-]{43}$/;

export interface GeneratedApiKey {
  /** Full key value. Shown to the merchant once, never stored. */
  value: string;
  prefix: string;
  /** SHA-256 of the full value; what the database keeps. */
  hash: Buffer;
  hint: string;
}

export interface ParsedApiKey {
  prefix: string;
  hash: Buffer;
}

/** Compared against when no key is found, so both paths do the same work. */
const DUMMY_HASH = createHash('sha256').update('no-such-api-key').digest();

export const hashApiKey = (value: string): Buffer =>
  createHash('sha256').update(value, 'utf8').digest();

/** `sk_test_<prefix>…<last 4>`: enough to recognize a key, useless to use one. */
export const apiKeyHint = (prefix: string, value: string): string =>
  `sk_test_${prefix}…${value.slice(-4)}`;

export function generateApiKey(): GeneratedApiKey {
  const prefix = randomBytes(6).toString('hex');
  const secret = randomBytes(32).toString('base64url');
  const value = `sk_test_${prefix}_${secret}`;
  return {
    value,
    prefix,
    hash: hashApiKey(value),
    hint: apiKeyHint(prefix, value),
  };
}

/**
 * Validates the format and hashes the value. Returns null for anything that
 * is not a well-formed key, so malformed input never reaches the database.
 */
export function parseApiKey(value: string): ParsedApiKey | null {
  const match = API_KEY_PATTERN.exec(value);
  if (!match) return null;
  return { prefix: match[1], hash: hashApiKey(value) };
}

/**
 * Constant-time comparison of the presented key's hash with the stored one.
 * With no stored hash (unknown prefix) it still compares, against a dummy, so
 * "unknown key" and "wrong secret" take the same time.
 */
export function apiKeyMatches(
  presented: Buffer,
  stored: Buffer | null,
): boolean {
  const usable = stored !== null && stored.length === DUMMY_HASH.length;
  const equal = timingSafeEqual(presented, usable ? stored : DUMMY_HASH);
  return usable && equal;
}
