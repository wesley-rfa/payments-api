import {
  API_KEY_PATTERN,
  apiKeyHint,
  apiKeyMatches,
  generateApiKey,
  hashApiKey,
  parseApiKey,
} from './api-key-secret.js';
import { isActive, needsLastUsedUpdate } from './api-key.js';
import { normalizeEmail } from './merchant.js';

/** The secret part; base64url may itself contain `_`, so cut by position. */
const secretOf = (value: string): string =>
  value.slice('sk_test_'.length + 12 + 1);

describe('API key secret', () => {
  it('generates keys in the documented format', () => {
    const key = generateApiKey();
    expect(key.value).toMatch(API_KEY_PATTERN);
    expect(key.value.startsWith(`sk_test_${key.prefix}_`)).toBe(true);
    expect(key.hash).toEqual(hashApiKey(key.value));
    expect(key.hash).toHaveLength(32);
  });

  it('carries 256 bits of randomness in the secret part', () => {
    const secret = secretOf(generateApiKey().value);
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
  });

  it('never repeats a key or prefix in practice', () => {
    const keys = Array.from({ length: 500 }, () => generateApiKey());
    expect(new Set(keys.map((k) => k.value)).size).toBe(500);
    expect(new Set(keys.map((k) => k.prefix)).size).toBe(500);
  });

  it('builds a hint that reveals only the prefix and the last 4 characters', () => {
    const key = generateApiKey();
    expect(key.hint).toBe(`sk_test_${key.prefix}…${key.value.slice(-4)}`);
    const secret = secretOf(key.value);
    expect(key.hint).not.toContain(secret.slice(0, -4));
    expect(apiKeyHint('abc', 'xyz1234')).toBe('sk_test_abc…1234');
  });

  it('parses a valid key into its prefix and hash', () => {
    const key = generateApiKey();
    expect(parseApiKey(key.value)).toEqual({
      prefix: key.prefix,
      hash: key.hash,
    });
  });

  it.each([
    ['empty', ''],
    ['wrong mode', 'sk_live_0123456789ab_' + 'A'.repeat(43)],
    ['upper-case prefix', 'sk_test_0123456789AB_' + 'A'.repeat(43)],
    ['short secret', 'sk_test_0123456789ab_' + 'A'.repeat(42)],
    ['long secret', 'sk_test_0123456789ab_' + 'A'.repeat(44)],
    ['bad character', 'sk_test_0123456789ab_' + 'A'.repeat(42) + '+'],
    ['surrounding spaces', ' sk_test_0123456789ab_' + 'A'.repeat(43)],
    ['trailing newline', 'sk_test_0123456789ab_' + 'A'.repeat(43) + '\n'],
  ])('rejects a malformed key (%s)', (_label, value) => {
    expect(parseApiKey(value)).toBeNull();
  });

  it('matches only the exact stored hash', () => {
    const key = generateApiKey();
    const other = generateApiKey();
    expect(apiKeyMatches(key.hash, key.hash)).toBe(true);
    expect(apiKeyMatches(key.hash, other.hash)).toBe(false);
  });

  it('does not match when nothing is stored or the stored hash is corrupt', () => {
    const key = generateApiKey();
    expect(apiKeyMatches(key.hash, null)).toBe(false);
    expect(apiKeyMatches(key.hash, Buffer.alloc(3))).toBe(false);
  });
});

describe('API key rules', () => {
  it('treats a key as active until it is revoked', () => {
    expect(isActive({ revokedAt: null })).toBe(true);
    expect(isActive({ revokedAt: new Date() })).toBe(false);
  });

  it('updates the last use at most once per minute', () => {
    const now = new Date('2026-12-18T10:00:00Z');
    expect(needsLastUsedUpdate({ lastUsedAt: null }, now)).toBe(true);
    expect(
      needsLastUsedUpdate(
        { lastUsedAt: new Date('2026-12-18T09:59:30Z') },
        now,
      ),
    ).toBe(false);
    expect(
      needsLastUsedUpdate(
        { lastUsedAt: new Date('2026-12-18T09:59:00Z') },
        now,
      ),
    ).toBe(true);
  });
});

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => {
    expect(normalizeEmail('  Ops@Acme.TEST ')).toBe('ops@acme.test');
  });
});
