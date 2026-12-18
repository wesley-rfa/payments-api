import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import request from 'supertest';
import { REDIS_IMAGE } from './setup/containers.global-setup.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';

const docker = (...args: string[]) => promisify(execFile)('docker', args);

/**
 * Fail open: with the rate-limit Redis paused (no answer) or stopped, the API
 * keeps serving authenticated requests quickly. Own file and own Redis, since
 * the container is paused and stopped here.
 */
describe('Rate limit fails open (e2e, User Story 5)', () => {
  let redis: StartedRedisContainer;
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let key: string;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    redis = await new RedisContainer(REDIS_IMAGE).start();
    app = await createTestApp({
      REDIS_URL: redis.getConnectionUrl(),
      RATE_LIMIT_PER_MINUTE: '5',
    });
    http = app.getHttpServer();
    // Start from a connected Redis, so no startup warning is logged first.
    await vi.waitFor(
      async () => {
        const res = await request(http).get('/health/ready');
        expect(res.status).toBe(200);
      },
      { timeout: 15_000, interval: 200 },
    );
    ({ key } = await onboardMerchant(http));
  });
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn');
  });
  afterEach(() => warn.mockRestore());
  afterAll(async () => {
    await app.close();
    await redis.stop().catch(() => {});
  });

  const timedMe = async () => {
    const started = performance.now();
    const res = await request(http)
      .get('/v1/merchants/me')
      .set('authorization', bearer(key));
    return { status: res.status, ms: performance.now() - started };
  };

  it('serves requests without delay while Redis does not answer', async () => {
    await docker('pause', redis.getId());
    try {
      // More requests than the limit: nothing is counted, nothing is blocked.
      const results = [];
      for (let i = 0; i < 8; i += 1) results.push(await timedMe());
      expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
      for (const { ms } of results) expect(ms).toBeLessThan(500);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('Rate limiting skipped (fail open)'),
      );
    } finally {
      await docker('unpause', redis.getId());
    }
  });

  it('serves requests while Redis is stopped', async () => {
    await redis.stop();
    const results = [];
    for (let i = 0; i < 8; i += 1) results.push(await timedMe());
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    for (const { ms } of results) expect(ms).toBeLessThan(500);
  });
});
