import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentMerchant } from '../../../shared/auth/decorators.js';
import type { MerchantPrincipal } from '../../../shared/auth/principal.js';
import { Idempotent } from '../../../shared/idempotency/idempotent.decorator.js';
import {
  type Page,
  type PageQuery,
  pageQuerySchema,
} from '../../../shared/pagination/cursor.js';
import { ManageWebhookEndpoints } from '../application/manage-endpoints.js';
import {
  type CreateEndpointBody,
  createEndpointSchema,
  type UpdateEndpointBody,
  updateEndpointSchema,
  webhookIdSchema,
} from './schemas.js';
import {
  type EndpointView,
  type EndpointWithSecretView,
  toEndpointView,
  toEndpointWithSecretView,
  withoutWebhookSecret,
} from './views.js';

/** The authenticated merchant's webhook endpoints (feature 005). */
@Controller({ path: 'webhook-endpoints', version: '1' })
export class WebhookEndpointsController {
  constructor(private readonly endpoints: ManageWebhookEndpoints) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Idempotent({ stored: withoutWebhookSecret })
  async create(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Body({ schema: createEndpointSchema }) body: CreateEndpointBody,
  ): Promise<EndpointWithSecretView> {
    const { endpoint, secret } = await this.endpoints.create(
      caller.merchantId,
      body,
    );
    return toEndpointWithSecretView(endpoint, secret);
  }

  @Get()
  async list(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<Page<EndpointView>> {
    const page = await this.endpoints.list(
      caller.merchantId,
      query.cursor ?? null,
      query.limit,
    );
    return { data: page.data.map(toEndpointView), nextCursor: page.nextCursor };
  }

  @Get(':id')
  async get(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) id: string,
  ): Promise<EndpointView> {
    return toEndpointView(await this.endpoints.get(caller.merchantId, id));
  }

  @Patch(':id')
  @Idempotent()
  async update(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) id: string,
    @Body({ schema: updateEndpointSchema }) body: UpdateEndpointBody,
  ): Promise<EndpointView> {
    return toEndpointView(
      await this.endpoints.update(caller.merchantId, id, body),
    );
  }

  @Delete(':id')
  @HttpCode(204)
  @Idempotent()
  async delete(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) id: string,
  ): Promise<void> {
    await this.endpoints.delete(caller.merchantId, id);
  }

  @Post(':id/rotate-secret')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Idempotent({ stored: withoutWebhookSecret })
  async rotateSecret(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: webhookIdSchema }) id: string,
  ): Promise<EndpointWithSecretView> {
    const { endpoint, secret } = await this.endpoints.rotateSecret(
      caller.merchantId,
      id,
    );
    return toEndpointWithSecretView(endpoint, secret);
  }
}
