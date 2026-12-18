import { Injectable } from '@nestjs/common';
import { generateApiKey } from '../domain/api-key-secret.js';
import type { ApiKey } from '../domain/api-key.js';
import { type Merchant, normalizeEmail } from '../domain/merchant.js';
import { MerchantRepository } from '../domain/ports.js';

export interface OnboardedMerchant {
  merchant: Merchant;
  apiKey: ApiKey;
  /** The full key value: returned once, never stored. */
  keyValue: string;
}

/** The operator registers a merchant, which gets its first API key. */
@Injectable()
export class OnboardMerchant {
  constructor(private readonly merchants: MerchantRepository) {}

  async execute(input: {
    name: string;
    email: string;
  }): Promise<OnboardedMerchant> {
    const { value, prefix, hash, hint } = generateApiKey();
    const { merchant, apiKey } = await this.merchants.createWithKey(
      { name: input.name.trim(), email: normalizeEmail(input.email) },
      { prefix, hash, hint },
    );
    return { merchant, apiKey, keyValue: value };
  }
}
