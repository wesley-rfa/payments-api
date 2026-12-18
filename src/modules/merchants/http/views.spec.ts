import { withoutSecret } from './views.js';

describe('withoutSecret', () => {
  it('withholds the key of a created key view', () => {
    expect(
      withoutSecret({ id: 'k1', hint: 'sk_test_…abcd', key: 'sk_test_x' }),
    ).toEqual({
      id: 'k1',
      hint: 'sk_test_…abcd',
      key: null,
    });
  });

  it('withholds the first key of an onboarding response', () => {
    expect(
      withoutSecret({
        merchant: { id: 'm1' },
        apiKey: { id: 'k1', key: 'sk_test_x' },
      }),
    ).toEqual({ merchant: { id: 'm1' }, apiKey: { id: 'k1', key: null } });
  });

  it('leaves other bodies alone', () => {
    expect(withoutSecret(undefined)).toBeUndefined();
    expect(withoutSecret({ id: 'p1' })).toEqual({ id: 'p1' });
  });

  it('does not change the response the client receives', () => {
    const body = { id: 'k1', key: 'sk_test_x' };
    withoutSecret(body);
    expect(body.key).toBe('sk_test_x');
  });
});
