import { Module } from '@nestjs/common';
import { PaymentSummaryConsumer } from './payment-summary.consumer.js';
import { PaymentSummaryController } from './payment-summary.controller.js';
import { PaymentSummaryRepository } from './payment-summary.repository.js';

/**
 * A read model of payments, fed only by payment events (feature 004). It never
 * reads the payments tables: events are its only input.
 */
@Module({
  controllers: [PaymentSummaryController],
  providers: [PaymentSummaryRepository, PaymentSummaryConsumer],
  exports: [PaymentSummaryConsumer],
})
export class PaymentSummaryModule {}
