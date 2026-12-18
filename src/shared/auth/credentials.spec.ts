import { bearerToken, operatorKeyMatches } from './credentials.js';

describe('bearerToken', () => {
  it.each([
    ['Bearer abc', 'abc'],
    ['bearer abc', 'abc'],
    ['BEARER sk_test_x', 'sk_test_x'],
  ])('reads %j', (header, token) => {
    expect(bearerToken(header)).toBe(token);
  });

  it.each([
    [undefined],
    [''],
    ['Bearer'],
    ['Bearer '],
    ['Basic abc'],
    ['Bearer abc def'],
    ['Bearer  abc'],
    ['abc'],
  ])('rejects %j', (header) => {
    expect(bearerToken(header)).toBeNull();
  });
});

describe('operatorKeyMatches', () => {
  const key = 'operator-key-0123456789abcdefghijklmnop';

  it('accepts only the exact key', () => {
    expect(operatorKeyMatches(key, key)).toBe(true);
    expect(operatorKeyMatches(`${key}x`, key)).toBe(false);
    expect(operatorKeyMatches(key.slice(0, -1), key)).toBe(false);
    expect(operatorKeyMatches('', key)).toBe(false);
  });
});
