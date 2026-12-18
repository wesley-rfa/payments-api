import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import { type Page, toPage } from '../../../shared/pagination/cursor.js';
import { RefundRepository } from '../domain/ports.js';
import type { Refund } from '../domain/refund.js';

/** A payment's refunds, newest first, and single refunds (feature 006, FR-012). */
@Injectable()
export class ListRefunds {
  constructor(private readonly refunds: RefundRepository) {}

  async forPayment(
    merchantId: string,
    paymentId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Page<Refund>> {
    const rows = await this.refunds.listForPayment(
      merchantId,
      paymentId,
      beforeId,
      limit + 1,
    );
    // Another merchant's payment is answered like a missing one (decision 026).
    if (rows === null) throw new AppException('RESOURCE_NOT_FOUND');
    return toPage(rows, limit);
  }

  async get(merchantId: string, id: string): Promise<Refund> {
    const refund = await this.refunds.findById(merchantId, id);
    if (!refund) throw new AppException('RESOURCE_NOT_FOUND');
    return refund;
  }
}
