import { Module } from '@nestjs/common';
import { ConditionalModule } from '@nestjs/config';
import { AppConfigModule } from './config/config.module.js';
import { DiagnosticsModule } from './diagnostics/diagnostics.module.js';
import { HealthModule } from './health/health.module.js';
import { OutboxModule } from './infrastructure/outbox/outbox.module.js';
import { PrismaModule } from './infrastructure/prisma/prisma.module.js';
import { RabbitMqModule } from './infrastructure/rabbitmq/rabbitmq.module.js';
import { RedisModule } from './infrastructure/redis/redis.module.js';
import { MerchantsModule } from './modules/merchants/merchants.module.js';
import { PaymentSummaryModule } from './modules/payment-summary/payment-summary.module.js';
import { WebhooksModule } from './modules/webhooks/webhooks.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { AuthModule } from './shared/auth/auth.module.js';
import { ErrorsModule } from './shared/errors/errors.module.js';
import { IdempotencyModule } from './shared/idempotency/idempotency.module.js';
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
    MerchantsModule,
    PaymentsModule,
    // Publishes recorded domain events to RabbitMQ (feature 004).
    OutboxModule,
    // First event consumer: the per-merchant payment summary.
    PaymentSummaryModule,
    WebhooksModule,
    // Global guards: authentication, then per-key rate limiting.
    AuthModule.forRoot({ imports: [MerchantsModule] }),
    // Global interceptor for handlers marked @Idempotent().
    IdempotencyModule,
    // Test-only routes; absent in production.
    ConditionalModule.registerWhen(
      DiagnosticsModule,
      (env) => env.NODE_ENV !== 'production',
    ),
  ],
})
export class AppModule {}
