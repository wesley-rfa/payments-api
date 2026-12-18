import { Controller, Get } from '@nestjs/common';
import { CurrentMerchant } from '../../../shared/auth/decorators.js';
import type { MerchantPrincipal } from '../../../shared/auth/principal.js';
import { GetMerchantProfile } from '../application/get-merchant-profile.js';
import { type MerchantView, toMerchantView } from './views.js';

@Controller({ path: 'merchants', version: '1' })
export class MerchantsController {
  constructor(private readonly profile: GetMerchantProfile) {}

  /** The authenticated merchant's own profile. */
  @Get('me')
  async me(
    @CurrentMerchant() caller: MerchantPrincipal,
  ): Promise<MerchantView> {
    return toMerchantView(await this.profile.execute(caller.merchantId));
  }
}
