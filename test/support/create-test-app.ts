import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { inject } from 'vitest';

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
