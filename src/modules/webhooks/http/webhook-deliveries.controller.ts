import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { CurrentMerchant } from '../../../shared/auth/decorators.js';
import type { MerchantPrincipal } from '../../../shared/auth/principal.js';
import { Idempotent } from '../../../shared/idempotency/idempotent.decorator.js';
import {
  type Page,
  type PageQuery,
  pageQuerySchema,
} from '../../../shared/pagination/cursor.js';
import { ManageWebhookDeliveries } from '../application/manage-deliveries.js';
import { type DeliveryView, toDeliveryView } from './delivery-views.js';
import { webhookIdSchema } from './schemas.js';

/** The authenticated merchant's webhook deliveries (feature 005, US3). */
@Controller({ version: '1' })
export class WebhookDeliveriesController {
  constructor(private readonly deliveries: ManageWebhookDeliveries) {}

  @Get('webhook-endpoints/:id/deliveries')
  async list(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) endpointId: string,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<Page<DeliveryView>> {
    const page = await this.deliveries.listForEndpoint(
      caller.merchantId,
      endpointId,
      query.cursor ?? null,
      query.limit,
    );
    return { data: page.data.map(toDeliveryView), nextCursor: page.nextCursor };
  }

  @Get('webhook-deliveries/:id')
  async get(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) id: string,
  ): Promise<DeliveryView> {
    return toDeliveryView(await this.deliveries.get(caller.merchantId, id));
  }

  @Post('webhook-deliveries/:id/retry')
  @HttpCode(202)
  @Idempotent()
  async retry(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) id: string,
  ): Promise<DeliveryView> {
    return toDeliveryView(await this.deliveries.resend(caller.merchantId, id));
  }
}
