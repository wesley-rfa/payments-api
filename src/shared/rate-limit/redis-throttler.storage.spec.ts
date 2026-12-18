import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

function fakeRedis(status = 'ready') {
  const hit = vi.fn<(key: string, ttl: number) => Promise<[number, number]>>();
  const peek = vi.fn<(key: string) => Promise<[number, number]>>();
  const defineCommand = vi.fn();
  const redis = {
    status,
    defineCommand,
    rateLimitHit: hit,
    rateLimitPeek: peek,
  };
  return { redis: redis as unknown as Redis, hit, peek, defineCommand };
}

describe('RedisThrottlerStorage', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('defines its scripts once on the client', () => {
    const { redis, defineCommand } = fakeRedis();
    new RedisThrottlerStorage(redis);
    expect(defineCommand).toHaveBeenCalledTimes(2);
  });

  it('allows the limit and blocks the request after it', async () => {
    const { redis, hit } = fakeRedis();
    const storage = new RedisThrottlerStorage(redis);

    hit.mockResolvedValueOnce([5, 30_000]);
    expect(await storage.increment('rl:default:key:1', 60_000, 5)).toEqual({
      totalHits: 5,
      timeToExpire: 30,
      isBlocked: false,
      timeToBlockExpire: 30,
    });

    hit.mockResolvedValueOnce([6, 29_001]);
    expect(await storage.increment('rl:default:key:1', 60_000, 5)).toEqual({
      totalHits: 6,
      timeToExpire: 30,
      isBlocked: true,
      timeToBlockExpire: 30,
    });
    expect(hit).toHaveBeenLastCalledWith('rl:default:key:1', 60_000);
  });

  it('never reports less than one second until reset', async () => {
    const { redis, hit } = fakeRedis();
    hit.mockResolvedValueOnce([9, 1]);
    const record = await new RedisThrottlerStorage(redis).increment(
      'k',
      60_000,
      5,
    );
    expect(record.timeToBlockExpire).toBe(1);
  });

  it('fails open at once when Redis is not ready', async () => {
    const { redis, hit } = fakeRedis('reconnecting');
    const record = await new RedisThrottlerStorage(redis).increment(
      'k',
      60_000,
      5,
    );
    expect(record).toEqual({
      totalHits: 0,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    expect(hit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      'Rate limiting skipped (fail open): Redis is reconnecting',
    );
  });

  it('fails open when the script errors', async () => {
    const { redis, hit } = fakeRedis();
    hit.mockRejectedValueOnce(new Error('NOSCRIPT boom'));
    const record = await new RedisThrottlerStorage(redis).increment(
      'k',
      60_000,
      5,
    );
    expect(record.isBlocked).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      'Rate limiting skipped (fail open): NOSCRIPT boom',
    );
  });

  it('fails open quickly when Redis does not answer', async () => {
    const { redis, hit } = fakeRedis();
    hit.mockReturnValueOnce(new Promise(() => {}));
    const started = Date.now();
    const record = await new RedisThrottlerStorage(redis, 30).increment(
      'k',
      60_000,
      5,
    );
    expect(record.isBlocked).toBe(false);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('logs at most one warning per interval', async () => {
    const { redis } = fakeRedis('end');
    const storage = new RedisThrottlerStorage(redis);
    await storage.increment('k', 60_000, 5);
    await storage.increment('k', 60_000, 5);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('peeks without counting', async () => {
    const { redis, hit, peek } = fakeRedis();
    peek.mockResolvedValueOnce([3, 12_500]);
    expect(await new RedisThrottlerStorage(redis).peek('k')).toEqual({
      hits: 3,
      resetSeconds: 13,
    });
    expect(hit).not.toHaveBeenCalled();
  });

  it('skips Redis for a while after a failure, then tries again', async () => {
    const { redis, hit } = fakeRedis();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const storage = new RedisThrottlerStorage(redis);

    hit.mockRejectedValueOnce(new Error('timeout'));
    await storage.increment('k', 60_000, 5);
    expect(hit).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000 + 4_999);
    expect((await storage.increment('k', 60_000, 5)).isBlocked).toBe(false);
    expect(hit).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000 + 5_000);
    hit.mockResolvedValueOnce([6, 1_000]);
    expect((await storage.increment('k', 60_000, 5)).isBlocked).toBe(true);
    expect(hit).toHaveBeenCalledTimes(2);
  });
});
