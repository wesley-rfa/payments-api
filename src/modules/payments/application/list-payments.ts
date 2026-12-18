import { Injectable } from '@nestjs/common';
import { type Page, toPage } from '../../../shared/pagination/cursor.js';
import type { Payment } from '../domain/payment.js';
import { PaymentRepository } from '../domain/ports.js';

@Injectable()
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  /** Newest first; `beforeId` is the decoded cursor of the previous page. */
  async execute(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Page<Payment>> {
    // One extra row tells whether a next page exists.
    const rows = await this.payments.list(merchantId, beforeId, limit + 1);
    return toPage(rows, limit);
  }
}
