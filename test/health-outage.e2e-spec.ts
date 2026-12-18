import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from '@testcontainers/postgresql';
import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import {
  RedisContainer,
  type StartedRedisContainer,
} from '@testcontainers/redis';
import request from 'supertest';
import {
  POSTGRES_IMAGE,
  RABBITMQ_IMAGE,
  REDIS_IMAGE,
} from './setup/containers.global-setup.js';
import { createTestApp } from './support/create-test-app.js';

const docker = (action: 'pause' | 'unpause', id: string) =>
  promisify(execFile)('docker', [action, id]);
const WITHIN_10_S = { timeout: 10_000, interval: 250 };

// Own containers: pausing the shared ones would break the other test files.
describe('Readiness during dependency outages (e2e)', () => {
  let postgres: StartedPostgreSqlContainer;
  let redis: StartedRedisContainer;
  let rabbitmq: StartedRabbitMQContainer;
  let app: NestExpressApplication;

  const ready = () => request(app.getHttpServer()).get('/health/ready');

  async function expectReadiness(status: number, down?: string) {
    await vi.waitFor(async () => {
      const res = await ready();
      expect(res.status).toBe(status);
      if (down) expect(res.body.error?.[down]?.status).toBe('down');
    }, WITHIN_10_S);
  }

  beforeAll(async () => {
    [postgres, redis, rabbitmq] = await Promise.all([
      new PostgreSqlContainer(POSTGRES_IMAGE).start(),
      new RedisContainer(REDIS_IMAGE).start(),
      new RabbitMQContainer(RABBITMQ_IMAGE).start(),
    ]);
    // The app boots while the database is frozen.
    await docker('pause', postgres.getId());
    app = await createTestApp({
      DATABASE_URL: postgres.getConnectionUri(),
      REDIS_URL: redis.getConnectionUrl(),
      RABBITMQ_URL: rabbitmq.getAmqpUrl(),
    });
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await Promise.all([postgres?.stop(), redis?.stop(), rabbitmq?.stop()]);
  });

  it('starts with the database down, reports it, and recovers when it returns', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    await expectReadiness(503, 'database');
    await docker('unpause', postgres.getId());
    await expectReadiness(200);
  });

  it('reports the cache down while it is frozen, keeps liveness up, and recovers', async () => {
    await docker('pause', redis.getId());
    await expectReadiness(503, 'cache');
    await request(app.getHttpServer()).get('/health/live').expect(200);
    await docker('unpause', redis.getId());
    await expectReadiness(200);
  });

  it('reports the broker down while it is frozen, keeps liveness up, and recovers', async () => {
    await docker('pause', rabbitmq.getId());
    await expectReadiness(503, 'broker');
    await request(app.getHttpServer()).get('/health/live').expect(200);
    await docker('unpause', rabbitmq.getId());
    await expectReadiness(200);
  });

  it('never exposes connection details in the report', async () => {
    await docker('pause', redis.getId());
    const res = await vi.waitFor(async () => {
      const r = await ready();
      expect(r.status).toBe(503);
      return r;
    }, WITHIN_10_S);
    await docker('unpause', redis.getId());
    expect(JSON.stringify(res.body)).not.toMatch(
      /redis:\/\/|postgres(ql)?:\/\/|amqp:\/\/|password/i,
    );
  });
});
