import { canonicalJson, fingerprint, normalizePath } from './fingerprint.js';
import { idempotencyKeySchema } from './idempotency-key.schema.js';

describe('canonicalJson', () => {
  it('sorts object keys at every level and drops whitespace', () => {
    expect(
      canonicalJson({ b: 2, a: { d: [3, { f: 1, e: 2 }], c: null } }),
    ).toBe('{"a":{"c":null,"d":[3,{"e":2,"f":1}]},"b":2}');
  });

  it('keeps the order of arrays', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it('keeps a __proto__ key, so its value is compared', () => {
    const a: unknown = JSON.parse('{"metadata":{"__proto__":"a"}}');
    const b: unknown = JSON.parse('{"metadata":{"__proto__":"b"}}');
    expect(canonicalJson(a)).toBe('{"metadata":{"__proto__":"a"}}');
    expect(canonicalJson(a)).not.toBe(canonicalJson(b));
  });

  it('escapes strings like JSON', () => {
    expect(canonicalJson({ 'k"': 'v\n' })).toBe('{"k\\"":"v\\n"}');
  });
});

describe('normalizePath', () => {
  it.each([
    ['/v1/payments/', '/v1/payments'],
    ['/V1/Payments', '/v1/payments'],
    ['/v1/payments//', '/v1/payments'],
    ['/', '/'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePath(input)).toBe(expected);
  });
});

describe('fingerprint', () => {
  const body = { amount: 1050, currency: 'BRL' };
  const base = fingerprint('POST', '/v1/payments', body);

  it('is a SHA-256 hex digest', () => {
    expect(base).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores field order, whitespace, method case and a trailing slash', () => {
    const reordered: unknown = JSON.parse(
      '{ "currency": "BRL",   "amount": 1050 }',
    );
    expect(fingerprint('post', '/v1/payments/', reordered)).toBe(base);
  });

  it('differs for another method, path or body', () => {
    expect(fingerprint('PUT', '/v1/payments', body)).not.toBe(base);
    expect(fingerprint('POST', '/v1/api-keys', body)).not.toBe(base);
    expect(
      fingerprint('POST', '/v1/payments', { ...body, amount: 1051 }),
    ).not.toBe(base);
  });

  it('distinguishes no body from an empty object', () => {
    expect(fingerprint('POST', '/v1/api-keys', undefined)).not.toBe(
      fingerprint('POST', '/v1/api-keys', {}),
    );
  });
});

describe('idempotencyKeySchema', () => {
  it.each(['a', 'order-1001', ' ~', 'x'.repeat(255)])('accepts %j', (key) => {
    expect(idempotencyKeySchema.safeParse(key).success).toBe(true);
  });

  it.each(['', 'x'.repeat(256), 'café', 'tab\there', 'nul\u0000'])(
    'rejects %j',
    (key) => {
      expect(idempotencyKeySchema.safeParse(key).success).toBe(false);
    },
  );
});
