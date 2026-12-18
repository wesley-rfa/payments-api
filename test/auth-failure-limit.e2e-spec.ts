import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import request from 'supertest';
import { REDIS_IMAGE } from './setup/containers.global-setup.js';
import { createTestApp, waitUntilReady } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';

describe('Failed authentication limit (e2e)', () => {
  let redis: StartedRedisContainer;
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;

  beforeAll(async () => {
    // Own Redis: the failure counter is per client address, and every test
    // file calls from the same one.
    redis = await new RedisContainer(REDIS_IMAGE).start();
    app = await createTestApp({
      REDIS_URL: redis.getConnectionUrl(),
      AUTH_FAILURE_LIMIT_PER_MINUTE: '3',
      // One proxy in front: the client address comes from X-Forwarded-For.
      TRUST_PROXY: '1',
    });
    http = app.getHttpServer();
    await waitUntilReady(http);
  });
  afterAll(async () => {
    await app.close();
    await redis.stop();
  });

  const me = (authorization: string, clientIp: string) =>
    request(http)
      .get('/v1/merchants/me')
      .set('x-forwarded-for', clientIp)
      .set('authorization', authorization);

  it('blocks an address after too many failures, even with a valid key', async () => {
    const { key } = await onboardMerchant(http);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect((await me('Bearer sk_test_guess', '203.0.113.7')).status).toBe(
        401,
      );
    }
    const blocked = await me(bearer(key), '203.0.113.7');
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(60);

    // Another client address behind the same proxy is not affected.
    expect((await me(bearer(key), '203.0.113.8')).status).toBe(200);
  });
});
