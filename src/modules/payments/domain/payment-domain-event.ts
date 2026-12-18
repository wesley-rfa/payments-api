import type { PaymentStatus, Payment } from './payment.js';
import type { NewPaymentEvent, PaymentEventType } from './payment-event.js';
import { type PaymentSnapshot, toPaymentSnapshot } from './payment-snapshot.js';

/** Version of the payment event envelope (contracts/payment-event.schema.json). */
export const PAYMENT_EVENT_SCHEMA_VERSION = 1;
export const PAYMENT_AGGREGATE = 'payment';

export type PaymentDomainEventType = `payment.${PaymentEventType}`;

export const PAYMENT_DOMAIN_EVENT_TYPES: readonly PaymentDomainEventType[] = [
  'payment.created',
  'payment.authorized',
  'payment.failed',
  'payment.captured',
  'payment.canceled',
  'payment.refunded',
];

/** The part of the envelope specific to payment events. */
export interface PaymentEventPayload {
  [field: string]: unknown;
  paymentId: string;
  previousStatus: PaymentStatus | null;
  data: { payment: PaymentSnapshot };
}

/** A payment event as the outbox stores it, before it gets an id. */
export interface PaymentEventRecord {
  type: PaymentDomainEventType;
  schemaVersion: number;
  aggregateType: typeof PAYMENT_AGGREGATE;
  aggregateId: string;
  merchantId: string;
  sequence: number;
  occurredAt: Date;
  payload: PaymentEventPayload;
}

/**
 * The domain event of one history entry: same type, same time, same sequence,
 * and the payment as it is after the change (FR-001, FR-002).
 */
export function buildPaymentEventRecord(
  payment: Payment,
  entry: Pick<NewPaymentEvent, 'type' | 'fromStatus' | 'occurredAt'>,
  sequence: number,
): PaymentEventRecord {
  return {
    type: `payment.${entry.type}`,
    schemaVersion: PAYMENT_EVENT_SCHEMA_VERSION,
    aggregateType: PAYMENT_AGGREGATE,
    aggregateId: payment.id,
    merchantId: payment.merchantId,
    sequence,
    occurredAt: entry.occurredAt,
    payload: {
      paymentId: payment.id,
      previousStatus: entry.fromStatus,
      data: { payment: toPaymentSnapshot(payment) },
    },
  };
}
