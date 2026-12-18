import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import { type Page, toPage } from '../../../shared/pagination/cursor.js';
import {
  WebhookDeliveryRepository,
  WebhookEndpointRepository,
} from '../domain/ports.js';
import type { WebhookDelivery } from '../domain/webhook-delivery.js';

/** A merchant's view of webhook deliveries, and resending (feature 005, US3). */
@Injectable()
export class ManageWebhookDeliveries {
  constructor(
    private readonly deliveries: WebhookDeliveryRepository,
    private readonly endpoints: WebhookEndpointRepository,
  ) {}

  async listForEndpoint(
    merchantId: string,
    endpointId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Page<WebhookDelivery>> {
    if (!(await this.endpoints.find(merchantId, endpointId)))
      throw new AppException('RESOURCE_NOT_FOUND');
    return toPage(
      await this.deliveries.listForEndpoint(
        merchantId,
        endpointId,
        beforeId,
        limit + 1,
      ),
      limit,
    );
  }

  async get(merchantId: string, id: string): Promise<WebhookDelivery> {
    const delivery = await this.deliveries.find(merchantId, id);
    if (!delivery) throw new AppException('RESOURCE_NOT_FOUND');
    return delivery;
  }

  /** Delivered or dead → pending again; pending → 409; not visible → 404. */
  async resend(merchantId: string, id: string): Promise<WebhookDelivery> {
    const resent = await this.deliveries.resend(merchantId, id);
    if (resent) return resent;
    const current = await this.deliveries.find(merchantId, id);
    if (!current) throw new AppException('RESOURCE_NOT_FOUND');
    throw new AppException('WEBHOOK_DELIVERY_NOT_RETRYABLE');
  }
}
