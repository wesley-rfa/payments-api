import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { EventConsumer } from '../../infrastructure/messaging/event-consumer.js';
import { PAYMENT_SUMMARY_TOPOLOGY } from '../../infrastructure/messaging/topology.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import { RabbitMqConnection } from '../../infrastructure/rabbitmq/rabbitmq.connection.js';
import type { EventEnvelope } from '../../shared/events/event-envelope.js';
import { PaymentSummaryRepository } from './payment-summary.repository.js';
import { toSummaryEntry } from './summary-entry.js';

/**
 * Keeps each merchant's payment summary from payment events (feature 004). Its
 * effect and its inbox record commit together, so duplicates count once.
 */
@Injectable()
export class PaymentSummaryConsumer extends EventConsumer {
  readonly topology = PAYMENT_SUMMARY_TOPOLOGY;

  constructor(
    prisma: PrismaService,
    connection: RabbitMqConnection,
    config: AppConfigService,
    private readonly summaries: PaymentSummaryRepository,
  ) {
    super(prisma, connection, config);
  }

  protected handle(
    event: EventEnvelope,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    return this.summaries.apply(tx, toSummaryEntry(event));
  }
}
