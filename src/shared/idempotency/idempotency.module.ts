import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { IdempotencyInterceptor } from './idempotency.interceptor.js';
import { IdempotencyPurgeJob } from './idempotency-purge.job.js';
import { IdempotencyStore } from './idempotency.store.js';
import { PrismaIdempotencyStore } from './prisma-idempotency.store.js';

/**
 * Idempotency for write endpoints: a global interceptor that acts only on
 * handlers marked @Idempotent(), its PostgreSQL store and the purge job.
 */
@Module({
  imports: [ScheduleModule.forRoot()],
  providers: [
    { provide: IdempotencyStore, useClass: PrismaIdempotencyStore },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    IdempotencyPurgeJob,
  ],
})
export class IdempotencyModule {}
