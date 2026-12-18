import { Module } from '@nestjs/common';
import { ManageWebhookEndpoints } from './application/manage-endpoints.js';
import { WebhookWorker } from './application/webhook-worker.js';
import {
  WebhookDeliveryRepository,
  WebhookEndpointRepository,
} from './domain/ports.js';
import { WebhookEndpointsController } from './http/webhook-endpoints.controller.js';
import { PrismaWebhookDeliveryRepository } from './infrastructure/prisma-webhook-delivery.repository.js';
import { PrismaWebhookEndpointRepository } from './infrastructure/prisma-webhook-endpoint.repository.js';
import { SecretBox } from './infrastructure/secret-box.js';
import { WebhookDispatchConsumer } from './infrastructure/webhook-dispatch.consumer.js';
import { WebhookSender } from './infrastructure/webhook-sender.js';

/**
 * Merchant webhooks (feature 005): endpoints, signed deliveries and retries.
 * Learns about payments only from events (constitution II).
 */
@Module({
  controllers: [WebhookEndpointsController],
  providers: [
    SecretBox,
    WebhookDispatchConsumer,
    WebhookSender,
    WebhookWorker,
    ManageWebhookEndpoints,
    {
      provide: WebhookEndpointRepository,
      useClass: PrismaWebhookEndpointRepository,
    },
    {
      provide: WebhookDeliveryRepository,
      useClass: PrismaWebhookDeliveryRepository,
    },
  ],
})
export class WebhooksModule {}
