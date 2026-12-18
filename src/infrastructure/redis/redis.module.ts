import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfigService } from '../../config/app-config.service.js';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

/** Reconnect delay: grows 200 ms per attempt, capped at 5 s. */
export const redisRetryDelay = (attempt: number): number =>
  Math.min(attempt * 200, 5_000);

function createRedisClient(config: AppConfigService): Redis {
  const logger = new Logger('Redis');
  const client = new Redis(config.get('REDIS_URL'), {
    // Fail fast while disconnected instead of queueing commands until reconnect.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2_000,
    // Fail a command on a connection that is open but not answering.
    commandTimeout: 2_000,
    keepAlive: 10_000,
    retryStrategy: redisRetryDelay,
  });
  let lastError: string | undefined;
  client.on('error', (error: NodeJS.ErrnoException) => {
    // Connection failures can be AggregateErrors with an empty message.
    const description = error.message || error.code || error.name;
    // ioredis keeps reconnecting; log each distinct error once, not every retry.
    if (description !== lastError) logger.warn(`Redis error: ${description}`);
    lastError = description;
  });
  client.on('ready', () => {
    if (lastError) logger.log('Redis connection restored');
    lastError = undefined;
  });
  return client;
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [AppConfigService],
      useFactory: createRedisClient,
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready') await this.redis.quit();
    else this.redis.disconnect();
  }
}
