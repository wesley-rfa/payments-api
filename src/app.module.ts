import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './infrastructure/prisma/prisma.module.js';
import { RabbitMqModule } from './infrastructure/rabbitmq/rabbitmq.module.js';
import { RedisModule } from './infrastructure/redis/redis.module.js';
import { ErrorsModule } from './shared/errors/errors.module.js';
import { AppI18nModule } from './shared/i18n/app-i18n.module.js';
import { AppLoggerModule } from './shared/logging/logger.module.js';

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    AppI18nModule,
    ErrorsModule,
    PrismaModule,
    RedisModule,
    RabbitMqModule,
    HealthModule,
  ],
})
export class AppModule {}
