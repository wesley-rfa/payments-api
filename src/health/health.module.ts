import { Module } from '@nestjs/common';
import { TerminusModule } from '@nestjs/terminus';
import { AppConfigService } from '../config/app-config.service.js';
import { PrismaHealthIndicator } from '../infrastructure/prisma/prisma.health.js';
import { RabbitMqHealthIndicator } from '../infrastructure/rabbitmq/rabbitmq.health.js';
import { RedisHealthIndicator } from '../infrastructure/redis/redis.health.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [
    TerminusModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        // On SIGTERM, readiness answers "shutting_down" for this long before the
        // server stops accepting connections, so the orchestrator stops routing.
        gracefulShutdownTimeoutMs: config.get('READINESS_DRAIN_MS'),
        errorLogStyle: 'pretty',
      }),
    }),
  ],
  controllers: [HealthController],
  providers: [
    PrismaHealthIndicator,
    RedisHealthIndicator,
    RabbitMqHealthIndicator,
  ],
})
export class HealthModule {}
