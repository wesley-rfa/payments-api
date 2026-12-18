import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { Merchant } from '../domain/merchant.js';
import { MerchantRepository } from '../domain/ports.js';

@Injectable()
export class GetMerchantProfile {
  constructor(private readonly merchants: MerchantRepository) {}

  async execute(merchantId: string): Promise<Merchant> {
    const merchant = await this.merchants.findById(merchantId);
    // Only reachable if the merchant vanished after authenticating.
    if (!merchant) throw new AppException('RESOURCE_NOT_FOUND');
    return merchant;
  }
}
