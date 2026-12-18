import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import request from 'supertest';
import { REDIS_IMAGE } from './setup/containers.global-setup.js';
import { createTestApp, waitUntilReady } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';

type Http = ReturnType<NestExpressApplication['getHttpServer']>;

describe('Rate limit per API key (e2e, User Story 5)', () => {
  let redis: StartedRedisContainer;
  let apps: NestExpressApplication[];
  let http: Http;
  let otherInstance: Http;

  beforeAll(async () => {
    // Own Redis, so the low limit and the counters of this file are isolated.
    redis = await new RedisContainer(REDIS_IMAGE).start();
    const env = {
      REDIS_URL: redis.getConnectionUrl(),
      RATE_LIMIT_PER_MINUTE: '5',
    };
    // Two instances of the API sharing one Redis.
    apps = [await createTestApp(env), await createTestApp(env)];
    http = apps[0]!.getHttpServer();
    otherInstance = apps[1]!.getHttpServer();
    await Promise.all([waitUntilReady(http), waitUntilReady(otherInstance)]);
  });
  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await redis.stop();
  });

  const me = (server: Http, key: string) =>
    request(server).get('/v1/merchants/me').set('authorization', bearer(key));
  const listKeys = (server: Http, key: string) =>
    request(server).get('/v1/api-keys').set('authorization', bearer(key));

  it('counts every endpoint against one limit per key', async () => {
    const { key } = await onboardMerchant(http);
    // Request 1 creates a second key of the same merchant.
    const second = await request(http)
      .post('/v1/api-keys')
      .set('authorization', bearer(key))
      .expect(201);

    const allowed = [
      await me(http, key),
      await listKeys(http, key),
      await me(http, key),
      await listKeys(http, key),
    ];
    expect(allowed.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(allowed.map((r) => r.headers['x-ratelimit-remaining'])).toEqual([
      '3',
      '2',
      '1',
      '0',
    ]);
    expect(allowed[0]!.headers['x-ratelimit-limit']).toBe('5');
    expect(Number(allowed[0]!.headers['x-ratelimit-reset'])).toBeGreaterThan(0);

    const blocked = await listKeys(http, key);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['content-type']).toMatch(
      /^application\/problem\+json/,
    );
    expect(blocked.body.code).toBe('TOO_MANY_REQUESTS');
    const retryAfter = Number(blocked.headers['retry-after']);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);

    // Another key of the same merchant has its own quota.
    await me(http, second.body.key).expect(200);
  });

  it('shares the counter between instances', async () => {
    const { key } = await onboardMerchant(http);
    for (let i = 0; i < 3; i += 1) await me(http, key).expect(200);
    for (let i = 0; i < 2; i += 1) await me(otherInstance, key).expect(200);
    expect((await me(otherInstance, key)).status).toBe(429);
    expect((await me(http, key)).status).toBe(429);
  });

  it('does not limit public routes', async () => {
    for (let i = 0; i < 8; i += 1) {
      const res = await request(http).get('/health/live').expect(200);
      expect(res.headers['x-ratelimit-limit']).toBeUndefined();
    }
  });
});
