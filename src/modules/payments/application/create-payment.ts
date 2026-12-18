import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import {
  newPayment,
  type Payment,
  type PaymentRequest,
  samePaymentRequest,
} from '../domain/payment.js';
import { PaymentRepository } from '../domain/ports.js';

/**
 * Creates a pending payment. The idempotency key is bound to the payment
 * forever: a key that already created one returns it when the request is the
 * same, and is rejected when it is not (research R5).
 */
@Injectable()
export class CreatePayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(
    merchantId: string,
    idempotencyKey: string,
    request: PaymentRequest,
  ): Promise<Payment> {
    const { payment, created } = await this.payments.create(
      merchantId,
      idempotencyKey,
      newPayment(request),
    );
    if (!created && !samePaymentRequest(payment, request)) {
      throw new AppException('IDEMPOTENCY_KEY_MISMATCH');
    }
    return payment;
  }
}
