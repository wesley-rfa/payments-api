import type { FailureCode, PaymentStatus } from './payment.js';

export type PaymentEventType =
  'created' | 'authorized' | 'failed' | 'captured' | 'canceled' | 'refunded';

/** One entry of a payment's history (FR-011). Insert-only. */
export interface PaymentEvent {
  id: string;
  paymentId: string;
  type: PaymentEventType;
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus;
  failureCode: FailureCode | null;
  /** The refund of a `refunded` entry, and its amount (feature 006); null otherwise. */
  refundId: string | null;
  amount: number | null;
  occurredAt: Date;
  /** 1 for created, then +1 per transition (feature 004). */
  sequence: number;
}

/** What a transition records; the repository assigns id and sequence. */
export type NewPaymentEvent = Omit<
  PaymentEvent,
  'id' | 'paymentId' | 'sequence'
>;

/** The first entry of every payment. */
export const createdEvent = (occurredAt: Date): NewPaymentEvent => ({
  type: 'created',
  fromStatus: null,
  toStatus: 'pending',
  failureCode: null,
  refundId: null,
  amount: null,
  occurredAt,
});
