import { Controller, Get } from '@nestjs/common';
import { CurrentMerchant } from '../../shared/auth/decorators.js';
import type { MerchantPrincipal } from '../../shared/auth/principal.js';
import {
  PaymentSummaryRepository,
  type SummaryRow,
} from './payment-summary.repository.js';

/**
 * The caller's payments by currency and status, built from events: eventually
 * consistent, a few seconds behind (contracts/openapi.yaml). Fixed size, so
 * not paginated.
 */
@Controller({ path: 'payment-summary', version: '1' })
export class PaymentSummaryController {
  constructor(private readonly summaries: PaymentSummaryRepository) {}

  @Get()
  async get(
    @CurrentMerchant() caller: MerchantPrincipal,
  ): Promise<{ data: SummaryRow[] }> {
    return { data: await this.summaries.summaryFor(caller.merchantId) };
  }
}
