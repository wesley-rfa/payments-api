import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import { type Page, toPage } from '../../../shared/pagination/cursor.js';
import type { PaymentEvent } from '../domain/payment-event.js';
import { PaymentRepository } from '../domain/ports.js';

/** A payment's history, oldest first (FR-011). */
@Injectable()
export class ListPaymentEvents {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(
    merchantId: string,
    paymentId: string,
    afterId: string | null,
    limit: number,
  ): Promise<Page<PaymentEvent>> {
    const rows = await this.payments.listEvents(
      merchantId,
      paymentId,
      afterId,
      limit + 1,
    );
    // Another merchant's payment is answered like a missing one (decision 026).
    if (rows === null) throw new AppException('RESOURCE_NOT_FOUND');
    return toPage(rows, limit);
  }
}
