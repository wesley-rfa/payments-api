import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import { RedisThrottlerStorage } from '../src/shared/rate-limit/redis-throttler.storage.js';

describe('RedisThrottlerStorage on a real Redis (e2e)', () => {
  let redis: Redis;
  let storage: RedisThrottlerStorage;

  beforeAll(async () => {
    redis = new Redis(inject('redisUrl'));
    await new Promise((resolve) => redis.once('ready', resolve));
    storage = new RedisThrottlerStorage(redis);
  });
  afterAll(() => redis.quit());

  it('counts atomically under concurrency and sets one expiry', async () => {
    const key = `rl:test:${randomUUID()}`;
    const records = await Promise.all(
      Array.from({ length: 50 }, () => storage.increment(key, 60_000, 10)),
    );
    expect(records.map((r) => r.totalHits).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1),
    );
    expect(records.filter((r) => r.isBlocked)).toHaveLength(40);
    const pttl = await redis.pttl(key);
    expect(pttl).toBeGreaterThan(55_000);
    expect(pttl).toBeLessThanOrEqual(60_000);
  });

  it('repairs a counter that lost its expiry', async () => {
    const key = `rl:test:${randomUUID()}`;
    await redis.set(key, '3');
    await storage.increment(key, 60_000, 10);
    expect(await redis.pttl(key)).toBeGreaterThan(0);
  });

  it('peeks the current count without counting', async () => {
    const key = `rl:test:${randomUUID()}`;
    expect(await storage.peek(key)).toMatchObject({ hits: 0 });
    await storage.hit(key, 60_000);
    await storage.hit(key, 60_000);
    expect(await storage.peek(key)).toMatchObject({ hits: 2 });
    expect(await storage.peek(key)).toMatchObject({ hits: 2 });
  });
});
