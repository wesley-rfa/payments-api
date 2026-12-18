import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from './redis.module.js';

@Injectable()
export class RedisHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /** `PING`; fails at once while disconnected (the offline queue is disabled). */
  isHealthy(key = 'cache') {
    return this.health
      .check(key)
      .attempt(async () => {
        await this.redis.ping().catch(() => {
          throw new Error('Cache is unreachable');
        });
      })
      .withTimeout('1s');
  }
}
