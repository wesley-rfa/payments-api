import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { inject } from 'vitest';

/** Environment for an app under test, pointing at the shared containers. */
export function testEnv(
  overrides: Record<string, string> = {},
): Record<string, string> {
  return {
    NODE_ENV: 'test',
    DATABASE_URL: inject('databaseUrl'),
    REDIS_URL: inject('redisUrl'),
    RABBITMQ_URL: inject('rabbitmqUrl'),
    ...overrides,
  };
}

/**
 * Builds the real application for e2e tests. Env is set before AppModule is
 * imported, because module options are evaluated on import.
 */
export async function createTestApp(
  env: Record<string, string> = {},
): Promise<INestApplication> {
  Object.assign(process.env, testEnv(env));
  const { AppModule } = await import('../../src/app.module.js');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}
