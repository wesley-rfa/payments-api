import type { Payment } from '../domain/payment.js';
import type { PaymentEvent } from '../domain/payment-event.js';

export interface PaymentView {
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
  createdAt: string;
  updatedAt: string;
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

/** Never includes the merchant id, the idempotency key or the provider's reference. */
export const toPaymentView = (payment: Payment): PaymentView => ({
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
  createdAt: payment.createdAt.toISOString(),
  updatedAt: payment.updatedAt.toISOString(),
});

export interface PaymentEventView {
  id: string;
  type: string;
  fromStatus: string | null;
  toStatus: string;
  failureCode: string | null;
  occurredAt: string;
}

export const toPaymentEventView = (event: PaymentEvent): PaymentEventView => ({
  id: event.id,
  type: event.type,
  fromStatus: event.fromStatus,
  toStatus: event.toStatus,
  failureCode: event.failureCode,
  occurredAt: event.occurredAt.toISOString(),
});
