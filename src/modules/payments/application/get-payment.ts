import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { Payment } from '../domain/payment.js';
import { PaymentRepository } from '../domain/ports.js';

/** Another merchant's payment is answered like a missing one (decision 026). */
@Injectable()
export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(merchantId: string, id: string): Promise<Payment> {
    const payment = await this.payments.findById(merchantId, id);
    if (!payment) throw new AppException('RESOURCE_NOT_FOUND');
    return payment;
  }
}
