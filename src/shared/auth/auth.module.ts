import {
  type DynamicModule,
  Module,
  type ModuleMetadata,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppConfigService } from '../../config/app-config.service.js';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.module.js';
import { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';
import { AuthGuard } from './auth.guard.js';
import { throttlerOptions } from './throttler-options.js';

const storageProvider = {
  provide: RedisThrottlerStorage,
  inject: [REDIS_CLIENT],
  useFactory: (redis: ConstructorParameters<typeof RedisThrottlerStorage>[0]) =>
    new RedisThrottlerStorage(redis),
};

@Module({
  providers: [storageProvider],
  exports: [storageProvider],
})
class RateLimitStorageModule {}

/**
 * Authentication and rate limiting for every route. Both global guards are
 * registered here, in order: AuthGuard identifies the caller, then
 * ThrottlerGuard counts the request against that caller's key.
 */
@Module({})
export class AuthModule {
  /** `imports` must provide the ApiKeyAuthenticator port. */
  static forRoot(options: {
    imports: ModuleMetadata['imports'];
  }): DynamicModule {
    return {
      module: AuthModule,
      imports: [
        ...(options.imports ?? []),
        RateLimitStorageModule,
        ThrottlerModule.forRootAsync({
          imports: [RateLimitStorageModule],
          inject: [AppConfigService, RedisThrottlerStorage],
          useFactory: (
            config: AppConfigService,
            storage: RedisThrottlerStorage,
          ) => throttlerOptions(config.get('RATE_LIMIT_PER_MINUTE'), storage),
        }),
      ],
      providers: [
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: ThrottlerGuard },
      ],
    };
  }
}
