import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../../../config/app-config.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  EventConsumer,
  type EventMeta,
} from '../../../infrastructure/messaging/event-consumer.js';
import { WEBHOOK_DISPATCH_TOPOLOGY } from '../../../infrastructure/messaging/topology.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { RabbitMqConnection } from '../../../infrastructure/rabbitmq/rabbitmq.connection.js';
import type { EventEnvelope } from '../../../shared/events/event-envelope.js';
import { ALL_EVENTS } from '../domain/webhook-endpoint.js';

/** The exact bytes sent on every attempt of a delivery (research R3). */
export const deliveryBody = (event: EventEnvelope): string =>
  JSON.stringify(event);

/**
 * Creates one pending delivery per endpoint that should receive the event
 * (feature 005, research R3), in the same transaction as the inbox record.
 */
@Injectable()
export class WebhookDispatchConsumer extends EventConsumer {
  readonly topology = WEBHOOK_DISPATCH_TOPOLOGY;

  constructor(
    prisma: PrismaService,
    connection: RabbitMqConnection,
    config: AppConfigService,
  ) {
    super(prisma, connection, config);
  }

  protected async handle(
    event: EventEnvelope,
    tx: Prisma.TransactionClient,
    meta: EventMeta,
  ): Promise<void> {
    // Endpoints of the event's merchant that are enabled, not deleted, existed
    // when the event happened, and subscribe to its type. FOR SHARE makes a
    // concurrent delete wait for this insert (and then cancel it) or be seen.
    await tx.$executeRaw`
      INSERT INTO webhook_deliveries
        (id, endpoint_id, merchant_id, event_id, event_type, body, correlation_id,
         status, next_attempt_at, updated_at)
      SELECT uuidv7(), e.id, e.merchant_id, ${event.id}::uuid, ${event.type},
             ${deliveryBody(event)}, ${meta.correlationId}, 'pending', now(), now()
      FROM (
        SELECT id, merchant_id FROM webhook_endpoints
        WHERE merchant_id = ${event.merchantId}::uuid
          AND status = 'enabled'
          AND deleted_at IS NULL
          AND created_at <= ${new Date(event.occurredAt)}
          AND (${ALL_EVENTS} = ANY(event_types) OR ${event.type} = ANY(event_types))
        FOR SHARE
      ) e
      ON CONFLICT (endpoint_id, event_id) DO NOTHING`;
  }
}
