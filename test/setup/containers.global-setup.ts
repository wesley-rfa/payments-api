import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer } from '@testcontainers/rabbitmq';
import { RedisContainer } from '@testcontainers/redis';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { TestProject } from 'vitest/node';

export const POSTGRES_IMAGE = 'postgres:19-alpine';
export const REDIS_IMAGE = 'redis:8.12-alpine';
export const RABBITMQ_IMAGE = 'rabbitmq:4.4-management-alpine';

const ROOT = join(import.meta.dirname, '..', '..');

/** Compiles src/ to dist/ so tests that spawn the real process run current code. */
async function buildApp(): Promise<void> {
  await promisify(execFile)('npx', ['nest', 'build'], { cwd: ROOT });
}

/** Applies the committed migrations, exactly as the compose `migrate` service does. */
async function migrate(databaseUrl: string): Promise<void> {
  await promisify(execFile)('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      PRISMA_HIDE_UPDATE_MESSAGE: 'true',
    },
  });
}

/**
 * Starts one Postgres, Redis and RabbitMQ container for the whole e2e run and
 * hands their URLs to the test files through `project.provide()`. Builds the
 * app at the same time, for the tests that spawn `node dist/main.js`, and
 * applies the database migrations once Postgres is up.
 */
export default async function setup(project: TestProject) {
  const [postgres, redis, rabbitmq] = await Promise.all([
    new PostgreSqlContainer(POSTGRES_IMAGE).start().then(async (container) => {
      await migrate(container.getConnectionUri());
      return container;
    }),
    new RedisContainer(REDIS_IMAGE).start(),
    new RabbitMQContainer(RABBITMQ_IMAGE).start(),
    buildApp(),
  ]);

  project.provide('databaseUrl', postgres.getConnectionUri());
  project.provide('redisUrl', redis.getConnectionUrl());
  project.provide('rabbitmqUrl', rabbitmq.getAmqpUrl());

  return async () => {
    await Promise.all([postgres.stop(), redis.stop(), rabbitmq.stop()]);
  };
}
