import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { OperatorOnly } from '../../../shared/auth/decorators.js';
import { Idempotent } from '../../../shared/idempotency/idempotent.decorator.js';
import { OnboardMerchant } from '../application/onboard-merchant.js';
import { type OnboardMerchantBody, onboardMerchantSchema } from './schemas.js';
import {
  type CreatedApiKeyView,
  type MerchantView,
  toCreatedApiKeyView,
  toMerchantView,
  withoutSecret,
} from './views.js';

/** Operator endpoints: authenticated with the operator key only. */
@OperatorOnly()
@Controller({ path: 'admin/merchants', version: '1' })
export class AdminMerchantsController {
  constructor(private readonly onboard: OnboardMerchant) {}

  @Post()
  @HttpCode(201)
  // The response carries a secret: no cache may keep it.
  @Header('Cache-Control', 'no-store')
  @Idempotent({ stored: withoutSecret })
  async create(
    @Body({ schema: onboardMerchantSchema }) body: OnboardMerchantBody,
  ): Promise<{ merchant: MerchantView; apiKey: CreatedApiKeyView }> {
    const { merchant, apiKey, keyValue } = await this.onboard.execute(body);
    return {
      merchant: toMerchantView(merchant),
      apiKey: toCreatedApiKeyView(apiKey, keyValue),
    };
  }
}
