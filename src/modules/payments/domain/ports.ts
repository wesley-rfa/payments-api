import type { NewPayment, Payment } from './payment.js';

export abstract class PaymentRepository {
  /**
   * Inserts the payment, or returns the merchant's existing payment for this
   * idempotency key with `created: false` (the key is unique per merchant).
   */
  abstract create(
    merchantId: string,
    idempotencyKey: string,
    payment: NewPayment,
  ): Promise<{ payment: Payment; created: boolean }>;

  /** The payment, only if it belongs to the merchant. */
  abstract findById(merchantId: string, id: string): Promise<Payment | null>;

  /** One merchant's payments, newest first, strictly older than `beforeId`. */
  abstract list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Payment[]>;
}
