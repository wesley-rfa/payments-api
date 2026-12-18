import type { Payment } from '../domain/payment.js';

export interface PaymentView {
  id: string;
  amount: number;
  currency: string;
  status: string;
  description: string | null;
  metadata: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

/** Never includes the merchant id or the idempotency key. */
export const toPaymentView = (payment: Payment): PaymentView => ({
  id: payment.id,
  amount: payment.amount,
  currency: payment.currency,
  status: payment.status,
  description: payment.description,
  metadata: payment.metadata,
  createdAt: payment.createdAt.toISOString(),
  updatedAt: payment.updatedAt.toISOString(),
});
