import { Module } from '@nestjs/common';
import { ManageWebhookEndpoints } from './application/manage-endpoints.js';
import { WebhookEndpointRepository } from './domain/ports.js';
import { PrismaWebhookEndpointRepository } from './infrastructure/prisma-webhook-endpoint.repository.js';
import { SecretBox } from './infrastructure/secret-box.js';

/**
 * Merchant webhooks (feature 005): endpoints, signed deliveries and retries.
 * Learns about payments only from events (constitution II).
 */
@Module({
  providers: [
    SecretBox,
    ManageWebhookEndpoints,
    {
      provide: WebhookEndpointRepository,
      useClass: PrismaWebhookEndpointRepository,
    },
  ],
})
export class WebhooksModule {}
