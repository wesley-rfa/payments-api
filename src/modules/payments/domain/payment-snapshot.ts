import type { Payment } from './payment.js';

/**
 * The payment as merchants see it: in API responses and inside events
 * (feature 004), so the two never drift apart. Never includes the merchant id,
 * the idempotency key or the provider's reference.
 */
export interface PaymentSnapshot {
  id: string;
  amount: number;
  currency: string;
  status: string;
  description: string | null;
  metadata: Record<string, string>;
  paymentMethod: string | null;
  failureCode: string | null;
  authorizedAt: string | null;
  capturedAt: string | null;
  failedAt: string | null;
  canceledAt: string | null;
  /** Sum of succeeded refunds (feature 006). */
  refundedAmount: number;
  refundedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export const toPaymentSnapshot = (payment: Payment): PaymentSnapshot => ({
  id: payment.id,
  amount: payment.amount,
  currency: payment.currency,
  status: payment.status,
  description: payment.description,
  metadata: payment.metadata,
  paymentMethod: payment.paymentMethod,
  failureCode: payment.failureCode,
  authorizedAt: iso(payment.authorizedAt),
  capturedAt: iso(payment.capturedAt),
  failedAt: iso(payment.failedAt),
  canceledAt: iso(payment.canceledAt),
  refundedAmount: payment.refundedAmount,
  refundedAt: iso(payment.refundedAt),
  createdAt: payment.createdAt.toISOString(),
  updatedAt: payment.updatedAt.toISOString(),
});
