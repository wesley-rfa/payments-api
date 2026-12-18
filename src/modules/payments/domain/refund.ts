import { nextAttemptDelay } from '../../../shared/retry/backoff.js';
import type { Currency } from './money.js';
import type { Payment } from './payment.js';

/** Why the merchant refunds (open question 24); optional. */
export const REFUND_REASONS = [
  'duplicate',
  'fraudulent',
  'requested_by_customer',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export type RefundStatus = 'pending' | 'succeeded' | 'failed';

export type RefundFailureCode = 'refund_declined' | 'provider_unavailable';

/** Money given back to the customer of a captured payment (feature 006). */
export interface Refund {
  id: string;
  paymentId: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  status: RefundStatus;
  reason: RefundReason | null;
  /** The amount as the request sent it; null = everything left (research R7). */
  requestedAmount: number | null;
  failureCode: RefundFailureCode | null;
  /** The provider's id for the refund (internal, never shown). */
  providerReference: string | null;
  /** Provider attempts so far, the request's own included. */
  attempts: number;
  /**
   * The last unknown outcome (internal). Once `timeout`, it stays `timeout`:
   * the provider may have refunded, so the refund is never given up (FR-009).
   */
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  succeededAt: Date | null;
  failedAt: Date | null;
}

/** What a merchant asks for. */
export interface RefundRequest {
  amount?: number;
  reason?: RefundReason;
}

/** The amount above what is still refundable (FR-003). */
export class RefundExceedsRefundableError extends Error {
  constructor(readonly refundableAmount: number) {
    super(`At most ${refundableAmount} can be refunded`);
    this.name = 'RefundExceedsRefundableError';
  }
}

/**
 * Captured amount minus succeeded refunds minus pending ones: a pending refund
 * already holds its amount (research R2).
 */
export function refundableAmount(
  payment: Pick<Payment, 'amount' | 'refundedAmount'>,
  pendingAmount: number,
): number {
  return Math.max(payment.amount - payment.refundedAmount - pendingAmount, 0);
}

/** The amount to refund: as requested, or everything still refundable. */
export function amountToRefund(
  request: RefundRequest,
  refundable: number,
): number {
  const amount = request.amount ?? refundable;
  if (amount < 1 || amount > refundable) {
    throw new RefundExceedsRefundableError(refundable);
  }
  return amount;
}

/**
 * Whether an existing refund was created by the same request (research R7):
 * an idempotency key is bound to one refund forever.
 */
export function sameRefundRequest(
  existing: Pick<Refund, 'paymentId' | 'requestedAmount' | 'reason'>,
  paymentId: string,
  request: RefundRequest,
): boolean {
  // The database stores UUIDs in lower case; a request may send upper case.
  return (
    existing.paymentId === paymentId.toLowerCase() &&
    existing.requestedAmount === (request.amount ?? null) &&
    existing.reason === (request.reason ?? null)
  );
}

/** What one provider attempt of a refund ended with. */
export type RefundAttemptOutcome =
  | { kind: 'succeeded'; providerReference: string }
  | { kind: 'declined' }
  /** Unavailable: the provider did nothing. Timeout: it may have refunded. */
  | { kind: 'unknown'; reason: 'unavailable' | 'timeout' };

export interface RefundRetrySchedule {
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
}

/** What a pending refund becomes after an attempt (research R5). */
export type RefundResolution =
  | { kind: 'succeed'; providerReference: string }
  | { kind: 'fail'; failureCode: RefundFailureCode }
  | {
      kind: 'retry';
      delayMs: number;
      lastError: 'unavailable' | 'timeout';
      /** A final timeout: kept pending because the provider may have refunded. */
      needsAttention: boolean;
    };

/**
 * `attempts` counts the attempt that just ended. Giving up is only safe when
 * every unknown outcome was a definite "unavailable": after any timeout the
 * money may have moved, so the refund stays pending at the longest wait
 * (FR-009). `everTimedOut` says an earlier attempt timed out.
 */
export function resolveAttempt(
  outcome: RefundAttemptOutcome,
  attempts: number,
  schedule: RefundRetrySchedule,
  everTimedOut = false,
  random: () => number = Math.random,
): RefundResolution {
  if (outcome.kind === 'succeeded') {
    return { kind: 'succeed', providerReference: outcome.providerReference };
  }
  if (outcome.kind === 'declined') {
    return { kind: 'fail', failureCode: 'refund_declined' };
  }
  const exhausted = attempts >= schedule.maxAttempts;
  if (exhausted && outcome.reason === 'unavailable' && !everTimedOut) {
    return { kind: 'fail', failureCode: 'provider_unavailable' };
  }
  return {
    kind: 'retry',
    delayMs: nextAttemptDelay(attempts, schedule, random),
    lastError: everTimedOut ? 'timeout' : outcome.reason,
    needsAttention: exhausted,
  };
}

/** The refund as merchants see it, in API answers and inside events. */
export interface RefundSnapshot {
  id: string;
  paymentId: string;
  amount: number;
  currency: string;
  status: RefundStatus;
  reason: RefundReason | null;
  failureCode: RefundFailureCode | null;
  createdAt: string;
  succeededAt: string | null;
  failedAt: string | null;
}

const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

export const toRefundSnapshot = (refund: Refund): RefundSnapshot => ({
  id: refund.id,
  paymentId: refund.paymentId,
  amount: refund.amount,
  currency: refund.currency,
  status: refund.status,
  reason: refund.reason,
  failureCode: refund.failureCode,
  createdAt: refund.createdAt.toISOString(),
  succeededAt: iso(refund.succeededAt),
  failedAt: iso(refund.failedAt),
});
