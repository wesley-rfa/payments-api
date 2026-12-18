import type { Payment } from '../domain/payment.js';
import type { PaymentEvent } from '../domain/payment-event.js';
import { type RefundSnapshot, toRefundSnapshot } from '../domain/refund.js';
import {
  type PaymentSnapshot,
  toPaymentSnapshot,
} from '../domain/payment-snapshot.js';

export type PaymentView = PaymentSnapshot;

/** The same snapshot events carry (feature 004). */
export const toPaymentView = (payment: Payment): PaymentView =>
  toPaymentSnapshot(payment);

export interface PaymentEventView {
  id: string;
  type: string;
  fromStatus: string | null;
  toStatus: string;
  failureCode: string | null;
  refundId: string | null;
  amount: number | null;
  occurredAt: string;
}

export const toPaymentEventView = (event: PaymentEvent): PaymentEventView => ({
  id: event.id,
  type: event.type,
  fromStatus: event.fromStatus,
  toStatus: event.toStatus,
  failureCode: event.failureCode,
  refundId: event.refundId,
  amount: event.amount,
  occurredAt: event.occurredAt.toISOString(),
});

/** A refund as merchants see it: the same snapshot refund events carry. */
export type RefundView = RefundSnapshot;
export const toRefundView = toRefundSnapshot;
