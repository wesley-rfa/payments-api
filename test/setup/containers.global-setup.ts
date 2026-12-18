import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RabbitMQContainer } from '@testcontainers/rabbitmq';
import { RedisContainer } from '@testcontainers/redis';
import type { TestProject } from 'vitest/node';

export const POSTGRES_IMAGE = 'postgres:19-alpine';
export const REDIS_IMAGE = 'redis:8.12-alpine';
export const RABBITMQ_IMAGE = 'rabbitmq:4.4-management-alpine';

/**
 * Starts one Postgres, Redis and RabbitMQ container for the whole e2e run and
 * hands their URLs to the test files through `project.provide()`.
 */
export default async function setup(project: TestProject) {
  const [postgres, redis, rabbitmq] = await Promise.all([
    new PostgreSqlContainer(POSTGRES_IMAGE).start(),
    new RedisContainer(REDIS_IMAGE).start(),
    new RabbitMQContainer(RABBITMQ_IMAGE).start(),
  ]);

  project.provide('databaseUrl', postgres.getConnectionUri());
  project.provide('redisUrl', redis.getConnectionUrl());
  project.provide('rabbitmqUrl', rabbitmq.getAmqpUrl());

  return async () => {
    await Promise.all([postgres.stop(), redis.stop(), rabbitmq.stop()]);
  };
}
