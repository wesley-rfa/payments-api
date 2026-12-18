import type { ExecutionContext } from '@nestjs/common';
import type { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';
import type { Principal } from './principal.js';
import {
  rateLimitKey,
  throttlerOptions,
  trackerOf,
} from './throttler-options.js';

const contextWith = (principal?: Principal) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ principal }) }),
  }) as unknown as ExecutionContext;

describe('throttler options', () => {
  const storage = {} as RedisThrottlerStorage;
  const options = throttlerOptions(7, storage);
  if (Array.isArray(options)) throw new Error('expected an options object');

  it('allows the configured requests per minute with the given storage', () => {
    expect(options.throttlers).toEqual([
      { name: 'default', ttl: 60_000, limit: 7 },
    ]);
    expect(options.storage).toBe(storage);
  });

  it('tracks a merchant by API key and the operator as one caller', () => {
    expect(
      trackerOf({ kind: 'merchant', merchantId: 'm', apiKeyId: 'k' }),
    ).toBe('key:k');
    expect(trackerOf({ kind: 'operator' })).toBe('operator');
  });

  it('uses one counter per key for every endpoint', () => {
    const a = rateLimitKey(contextWith(), 'key:k', 'default');
    const b = rateLimitKey(
      { ...contextWith(), getHandler: () => () => {} } as ExecutionContext,
      'key:k',
      'default',
    );
    expect(a).toBe('rl:default:key:k');
    expect(b).toBe(a);
    expect(options.generateKey).toBe(rateLimitKey);
  });

  it('skips requests without a caller (public routes)', async () => {
    expect(await options.skipIf!(contextWith())).toBe(true);
    expect(await options.skipIf!(contextWith({ kind: 'operator' }))).toBe(
      false,
    );
  });
});
