import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentMerchant } from '../../../shared/auth/decorators.js';
import { Idempotent } from '../../../shared/idempotency/idempotent.decorator.js';
import type { MerchantPrincipal } from '../../../shared/auth/principal.js';
import {
  type Page,
  type PageQuery,
  pageQuerySchema,
} from '../../../shared/pagination/cursor.js';
import { ManageApiKeys } from '../application/manage-api-keys.js';
import { apiKeyIdSchema } from './schemas.js';
import {
  type ApiKeyView,
  type CreatedApiKeyView,
  toApiKeyView,
  toCreatedApiKeyView,
  withoutSecret,
} from './views.js';

/** The authenticated merchant's own API keys. */
@Controller({ path: 'api-keys', version: '1' })
export class ApiKeysController {
  constructor(private readonly keys: ManageApiKeys) {}

  @Get()
  async list(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<Page<ApiKeyView>> {
    const page = await this.keys.list(
      caller.merchantId,
      query.cursor ?? null,
      query.limit,
    );
    return { data: page.data.map(toApiKeyView), nextCursor: page.nextCursor };
  }

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Idempotent({ stored: withoutSecret })
  async create(
    @CurrentMerchant() caller: MerchantPrincipal,
  ): Promise<CreatedApiKeyView> {
    const { apiKey, keyValue } = await this.keys.create(caller.merchantId);
    return toCreatedApiKeyView(apiKey, keyValue);
  }

  @Post(':id/rotate')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @Idempotent({ stored: withoutSecret })
  async rotate(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: apiKeyIdSchema }) id: string,
  ): Promise<CreatedApiKeyView> {
    const { apiKey, keyValue } = await this.keys.rotate(caller.merchantId, id);
    return toCreatedApiKeyView(apiKey, keyValue);
  }

  @Delete(':id')
  @HttpCode(204)
  @Idempotent()
  async revoke(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: apiKeyIdSchema }) id: string,
  ): Promise<void> {
    await this.keys.revoke(caller.merchantId, id);
  }
}
