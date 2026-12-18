import { createHash, timingSafeEqual } from 'node:crypto';

/** The token of an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer (\S+)$/i.exec(header);
  return match ? match[1]! : null;
}

const sha256 = (value: string): Buffer =>
  createHash('sha256').update(value, 'utf8').digest();

/**
 * Constant-time check of the operator key. Hashing both sides first makes the
 * lengths equal, so the comparison time does not reveal the key's length.
 */
export const operatorKeyMatches = (
  presented: string,
  configured: string,
): boolean => timingSafeEqual(sha256(presented), sha256(configured));
