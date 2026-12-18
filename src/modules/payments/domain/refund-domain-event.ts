import {
  type Refund,
  type RefundSnapshot,
  toRefundSnapshot,
} from './refund.js';

/** Version of the refund event envelope (contracts/refund-event.schema.json). */
export const REFUND_EVENT_SCHEMA_VERSION = 1;
export const REFUND_AGGREGATE = 'refund';

export type RefundDomainEventType =
  'refund.created' | 'refund.succeeded' | 'refund.failed';

export const REFUND_DOMAIN_EVENT_TYPES: readonly RefundDomainEventType[] = [
  'refund.created',
  'refund.succeeded',
  'refund.failed',
];

export interface RefundEventPayload {
  [field: string]: unknown;
  refundId: string;
  paymentId: string;
  previousStatus: 'pending' | null;
  data: { refund: RefundSnapshot };
}

/** A refund event as the outbox stores it, before it gets an id. */
export interface RefundEventRecord {
  type: RefundDomainEventType;
  schemaVersion: number;
  aggregateType: typeof REFUND_AGGREGATE;
  aggregateId: string;
  merchantId: string;
  sequence: number;
  occurredAt: Date;
  payload: RefundEventPayload;
}

/**
 * The event of a refund's change: `refund.created` (sequence 1) when it is
 * reserved, `refund.succeeded` or `refund.failed` (sequence 2) when it ends.
 */
export function buildRefundEventRecord(
  refund: Refund,
  occurredAt: Date,
): RefundEventRecord {
  const created = refund.status === 'pending';
  const type: RefundDomainEventType =
    refund.status === 'pending' ? 'refund.created' : `refund.${refund.status}`;
  return {
    type,
    schemaVersion: REFUND_EVENT_SCHEMA_VERSION,
    aggregateType: REFUND_AGGREGATE,
    aggregateId: refund.id,
    merchantId: refund.merchantId,
    sequence: created ? 1 : 2,
    occurredAt,
    payload: {
      refundId: refund.id,
      paymentId: refund.paymentId,
      previousStatus: created ? null : 'pending',
      data: { refund: toRefundSnapshot(refund) },
    },
  };
}
