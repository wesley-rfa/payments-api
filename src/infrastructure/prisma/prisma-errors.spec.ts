import { isBusyError, isUniqueViolation } from './prisma-errors.js';

const adapterError = (code: string, cause: Record<string, unknown>) => ({
  code,
  meta: { driverAdapterError: { cause } },
});

describe('isBusyError', () => {
  it.each([
    ['lock timeout', adapterError('P2010', { originalCode: '55P03' })],
    ['statement timeout', adapterError('P2010', { originalCode: '57014' })],
    ['transaction timeout', { code: 'P2028' }],
    ['pool timeout', { code: 'P2024' }],
    [
      'pool checkout timeout',
      new Error('timeout exceeded when trying to connect'),
    ],
    [
      'pool checkout timeout as a cause',
      new Error('wrapped', {
        cause: new Error('timeout exceeded when trying to connect'),
      }),
    ],
  ])('recognizes a %s', (_label, error) => {
    expect(isBusyError(error)).toBe(true);
  });

  it.each([
    ['a unique violation', adapterError('P2002', { originalCode: '23505' })],
    ['a plain error', new Error('boom')],
    ['nothing', undefined],
  ])('ignores %s', (_label, error) => {
    expect(isBusyError(error)).toBe(false);
  });
});

describe('isUniqueViolation', () => {
  it('matches only the named index', () => {
    const error = adapterError('P2002', {
      constraint: { index: 'merchants_email_key' },
    });
    expect(isUniqueViolation(error, 'merchants_email_key')).toBe(true);
    expect(isUniqueViolation(error, 'api_keys_prefix_key')).toBe(false);
    expect(isUniqueViolation(new Error('x'), 'merchants_email_key')).toBe(
      false,
    );
  });
});
