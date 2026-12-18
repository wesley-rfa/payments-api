import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { inject } from 'vitest';

/** Random operator key for this test run; never a real credential. */
export const TEST_OPERATOR_KEY = `test-operator-${randomBytes(24).toString('hex')}`;
/** Random key that encrypts webhook secrets in this test run. */
export const TEST_WEBHOOK_SECRET_KEY = randomBytes(32).toString('base64');

/** Environment for an app under test, pointing at the shared containers. */
export function testEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    RABBITMQ_URL: inject('rabbitmqUrl'),
    OPERATOR_API_KEY: TEST_OPERATOR_KEY,
    // Counters live in the Redis shared by every test file, and all requests
    // come from the same address and operator: high limits keep files from
    // throttling each other. Rate-limit tests use their own Redis and limits.
    RATE_LIMIT_PER_MINUTE: '100000',
    AUTH_FAILURE_LIMIT_PER_MINUTE: '10000',
    // The shared database and broker serve every test file at once: a relay or
    // consumer here would publish or consume other files' events. Feature 004
    // files turn them on against their own isolated stack.
    OUTBOX_RELAY_ENABLED: 'false',
    EVENT_CONSUMERS_ENABLED: 'false',
    WEBHOOK_WORKER_ENABLED: 'false',
    REFUND_WORKER_ENABLED: 'false',
    WEBHOOK_SECRET_KEY: TEST_WEBHOOK_SECRET_KEY,
    // Pinned so a developer's .env (read by the config module) cannot change
    // what the suites expect; files that need them on say so.
    WEBHOOK_ALLOW_HTTP: 'false',
    WEBHOOK_ALLOWED_PRIVATE_HOSTS: '',
    ...overrides,
  };
}

/**
 * Builds the real application for e2e tests with the same HTTP pipeline as
 * main.ts. Env is set before AppModule is imported, because some module
 * options are evaluated on import.
 */
export async function createTestApp(
  env: Record<string, string> = {},
): Promise<NestExpressApplication> {
  Object.assign(process.env, testEnv(env));
  const [{ AppModule }, { APP_OPTIONS, configureApp }] = await Promise.all([
    import('../../src/app.module.js'),
    import('../../src/app.setup.js'),
  ]);
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app =
    moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS);
  configureApp(app);
  await app.init();
  return app;
}

/**
 * Waits until readiness answers 200. Use it before tests whose results depend
 * on Redis counting: while Redis is still connecting, rate limiting fails open.
 */
export async function waitUntilReady(
  http: ReturnType<NestExpressApplication['getHttpServer']>,
): Promise<void> {
  const { default: request } = await import('supertest');
  await vi.waitFor(
    async () => {
      const res = await request(http).get('/health/ready');
      expect(res.status).toBe(200);
    },
    { timeout: 15_000, interval: 200 },
  );
}
