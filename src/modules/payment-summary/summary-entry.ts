import type { EventEnvelope } from '../../shared/events/event-envelope.js';

export const SUMMARY_CURRENCIES = ['BRL', 'USD', 'EUR'] as const;
export const SUMMARY_STATUSES = [
  'pending',
  'authorized',
  'captured',
  'failed',
  'canceled',
  'refunded',
] as const;

export type SummaryCurrency = (typeof SUMMARY_CURRENCIES)[number];
export type SummaryStatus = (typeof SUMMARY_STATUSES)[number];

/** The summary's record of one payment: its latest known state (research R7). */
export interface SummaryEntry {
  paymentId: string;
  merchantId: string;
  currency: SummaryCurrency;
  amount: number;
  status: SummaryStatus;
  /** Sum of succeeded refunds; 0 for events published before feature 006. */
  refundedAmount: number;
  sequence: number;
}

/** An event the summary cannot use; retrying cannot fix it. */
export class UnusableEventError extends Error {
  constructor(reason: string) {
    super(`Unusable payment event: ${reason}`);
    this.name = 'UnusableEventError';
  }
}

const isOneOf = <T extends string>(
  list: readonly T[],
  value: unknown,
): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

/**
 * Reads a payment event as a summary entry. Only the fields the summary needs
 * are checked; the module knows payments only through events (module boundary).
 */
export function toSummaryEntry(event: EventEnvelope): SummaryEntry {
  const payment = (
    event.data as { payment?: Record<string, unknown> } | undefined
  )?.payment;
  if (typeof payment !== 'object' || payment === null)
    throw new UnusableEventError('data.payment is missing');
  if (typeof payment.id !== 'string' || payment.id !== event.paymentId)
    throw new UnusableEventError('data.payment.id must match paymentId');
  if (!isOneOf(SUMMARY_CURRENCIES, payment.currency))
    throw new UnusableEventError('unknown currency');
  if (!Number.isSafeInteger(payment.amount) || (payment.amount as number) <= 0)
    throw new UnusableEventError('amount must be a positive integer');
  if (!isOneOf(SUMMARY_STATUSES, payment.status))
    throw new UnusableEventError('unknown status');
  const refundedAmount = payment.refundedAmount ?? 0;
  if (
    !Number.isSafeInteger(refundedAmount) ||
    (refundedAmount as number) < 0 ||
    (refundedAmount as number) > (payment.amount as number)
  )
    throw new UnusableEventError(
      'refundedAmount must be between 0 and the amount',
    );
  return {
    paymentId: payment.id,
    merchantId: event.merchantId,
    currency: payment.currency,
    amount: payment.amount as number,
    status: payment.status,
    refundedAmount: refundedAmount as number,
    sequence: event.sequence,
  };
}
