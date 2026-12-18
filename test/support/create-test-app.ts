import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { inject } from 'vitest';

/** Random operator key for this test run; never a real credential. */
export const TEST_OPERATOR_KEY = `test-operator-${randomBytes(24).toString('hex')}`;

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
