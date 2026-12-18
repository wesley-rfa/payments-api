import {
  confirmPaymentSchema,
  createPaymentSchema,
  paymentIdSchema,
} from './schemas.js';

const valid = { amount: 1050, currency: 'BRL' };
const parse = (body: unknown) => createPaymentSchema.safeParse(body);
const paths = (body: unknown) => {
  const result = parse(body);
  return result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
};

describe('createPaymentSchema', () => {
  it('accepts a minimal and a full payment', () => {
    expect(parse(valid).success).toBe(true);
    expect(
      parse({
        ...valid,
        description: 'Order 1001 — café 😀',
        metadata: { orderId: '1001', note: '' },
      }).success,
    ).toBe(true);
  });

  it.each([
    [{ ...valid, amount: 0 }, 'amount'],
    [{ ...valid, amount: -1 }, 'amount'],
    [{ ...valid, amount: 10.5 }, 'amount'],
    [{ ...valid, amount: '1050' }, 'amount'],
    [{ ...valid, amount: 1_000_000_000_000 }, 'amount'],
    [{ ...valid, currency: 'brl' }, 'currency'],
    [{ ...valid, currency: 'JPY' }, 'currency'],
    [{ ...valid, description: 'x'.repeat(256) }, 'description'],
    [{ ...valid, description: 'a\u0000b' }, 'description'],
    [{ ...valid, description: 'line\nbreak' }, 'description'],
    [{ ...valid, metadata: { ['k'.repeat(41)]: 'v' } }, 'metadata'],
    [{ ...valid, metadata: { '': 'v' } }, 'metadata'],
    [{ ...valid, metadata: { k: 'v'.repeat(501) } }, 'metadata.k'],
    [{ ...valid, metadata: { k: 1 } }, 'metadata.k'],
    [{ ...valid, metadata: { 'a\u0000': 'v' } }, 'metadata'],
    [{ ...valid, metadata: { k: 'a\u0000' } }, 'metadata.k'],
    [{ ...valid, metadata: ['x'] }, 'metadata'],
    [{ ...valid, description: 'a\ud800' }, 'description'],
    [{ ...valid, metadata: { k: '\udc00' } }, 'metadata.k'],
    [{ ...valid, metadata: { '\ud800': 'v' } }, 'metadata'],
    [{ ...valid, extra: true }, ''],
  ])('rejects %j at %j', (body, path) => {
    expect(paths(body)[0]?.startsWith(path)).toBe(true);
  });

  it('rejects more than 20 metadata keys', () => {
    const metadata = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`k${i}`, 'v']),
    );
    expect(paths({ ...valid, metadata })).toEqual(['metadata']);
  });

  it('rejects a __proto__ metadata key instead of dropping it', () => {
    const body: unknown = JSON.parse(
      '{"amount":1050,"currency":"BRL","metadata":{"__proto__":"x"}}',
    );
    expect(paths(body)).toEqual(['metadata']);
  });
});

describe('paymentIdSchema', () => {
  it('accepts UUIDs only', () => {
    expect(
      paymentIdSchema.safeParse('0193f1a0-0000-7000-8000-000000000000').success,
    ).toBe(true);
    expect(paymentIdSchema.safeParse('nope').success).toBe(false);
  });
});

describe('confirmPaymentSchema', () => {
  it.each(['pm_test_success', 'pm_test_flaky', 'pm_test_timeout'])(
    'accepts the test token %s',
    (paymentMethod) => {
      expect(confirmPaymentSchema.safeParse({ paymentMethod }).success).toBe(
        true,
      );
    },
  );

  it.each([
    ['a missing token', {}],
    ['an unknown token', { paymentMethod: 'pm_live_123' }],
    ['a card number', { paymentMethod: '4242424242424242' }],
    ['extra card fields', { paymentMethod: 'pm_test_success', cvc: '123' }],
  ])('rejects %s', (_label, body) => {
    expect(confirmPaymentSchema.safeParse(body).success).toBe(false);
  });
});
