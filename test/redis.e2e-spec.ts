import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../src/infrastructure/redis/redis.module.js';
import { createTestApp } from './support/create-test-app.js';

describe('Redis client', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('answers PING', async () => {
    const redis = app.get<Redis>(REDIS_CLIENT);
    await vi.waitFor(() => expect(redis.status).toBe('ready'));
    await expect(redis.ping()).resolves.toBe('PONG');
  });
});
