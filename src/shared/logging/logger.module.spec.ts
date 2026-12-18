import { callerOf } from './logger.module.js';

describe('callerOf', () => {
  it('logs merchant and key ids, never anything else', () => {
    expect(
      callerOf({ kind: 'merchant', merchantId: 'm-1', apiKeyId: 'k-1' }),
    ).toEqual({ merchantId: 'm-1', apiKeyId: 'k-1' });
    expect(callerOf({ kind: 'operator' })).toEqual({ caller: 'operator' });
    expect(callerOf(undefined)).toEqual({});
  });
});
