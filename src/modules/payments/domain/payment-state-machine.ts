import type { FailureCode, Payment, PaymentStatus } from './payment.js';
import type { NewPaymentEvent } from './payment-event.js';

/** What a merchant can ask a payment to do. */
export type PaymentAction = 'confirm' | 'capture' | 'cancel' | 'refund';

/**
 * The only allowed changes (research R1). `confirm` ends in `authorized` or
 * `failed` depending on the provider; the others have one target.
 */
const ALLOWED_FROM: Readonly<Record<PaymentAction, readonly PaymentStatus[]>> =
  {
    confirm: ['pending'],
    capture: ['authorized'],
    cancel: ['pending', 'authorized'],
    refund: ['captured'],
  };

/** The action is not allowed from the payment's current status. */
export class InvalidTransitionError extends Error {
  constructor(
    readonly currentStatus: PaymentStatus,
    readonly action: PaymentAction,
  ) {
    super(`A ${currentStatus} payment does not allow ${action}`);
    this.name = 'InvalidTransitionError';
  }
}

export function canTransition(
  status: PaymentStatus,
  action: PaymentAction,
): boolean {
  return ALLOWED_FROM[action].includes(status);
}

/** Throws `InvalidTransitionError` unless `action` is allowed from `status`. */
export function assertCanTransition(
  status: PaymentStatus,
  action: PaymentAction,
): void {
  if (!canTransition(status, action)) {
    throw new InvalidTransitionError(status, action);
  }
}

/** What happened at the provider, which decides the new state. */
export type TransitionOutcome =
  | {
      action: 'confirm';
      result: 'authorized';
      providerReference: string;
      paymentMethod: string;
    }
  | {
      action: 'confirm';
      result: 'declined';
      failureCode: FailureCode;
      paymentMethod: string;
    }
  | { action: 'capture' }
  | { action: 'cancel' }
  /** A refund the provider confirmed (feature 006). */
  | { action: 'refund'; refundId: string; amount: number };

export type PaymentChanges = Partial<
  Pick<
    Payment,
    | 'status'
    | 'paymentMethod'
    | 'providerReference'
    | 'failureCode'
    | 'authorizedAt'
    | 'capturedAt'
    | 'failedAt'
    | 'canceledAt'
    | 'refundedAmount'
    | 'refundedAt'
  >
>;

export interface Transition {
  changes: PaymentChanges;
  event: NewPaymentEvent;
}

/**
 * The one place that changes a payment's status (constitution III). Returns the
 * fields to update and the history entry to insert, in the same transaction.
 */
export function transition(
  payment: Pick<Payment, 'status' | 'amount' | 'refundedAmount'>,
  outcome: TransitionOutcome,
  now: Date,
): Transition {
  assertCanTransition(payment.status, outcome.action);
  const from = payment.status;
  const event = (
    toStatus: PaymentStatus,
    failureCode: FailureCode | null = null,
  ): NewPaymentEvent => ({
    type: toStatus === 'pending' ? 'created' : toStatus,
    fromStatus: from,
    toStatus,
    failureCode,
    refundId: null,
    amount: null,
    occurredAt: now,
  });

  switch (outcome.action) {
    case 'confirm':
      return outcome.result === 'authorized'
        ? {
            changes: {
              status: 'authorized',
              paymentMethod: outcome.paymentMethod,
              providerReference: outcome.providerReference,
              authorizedAt: now,
            },
            event: event('authorized'),
          }
        : {
            changes: {
              status: 'failed',
              paymentMethod: outcome.paymentMethod,
              failureCode: outcome.failureCode,
              failedAt: now,
            },
            event: event('failed', outcome.failureCode),
          };
    case 'capture':
      return {
        changes: { status: 'captured', capturedAt: now },
        event: event('captured'),
      };
    case 'cancel':
      return {
        changes: { status: 'canceled', canceledAt: now },
        event: event('canceled'),
      };
    case 'refund': {
      const refunded = payment.refundedAmount + outcome.amount;
      if (outcome.amount <= 0 || refunded > payment.amount) {
        throw new RangeError('A refund cannot exceed the captured amount');
      }
      const full = refunded === payment.amount;
      // A partial refund keeps the payment captured; its history entry is
      // still `refunded`, so every refund is visible in the history.
      return {
        changes: full
          ? { refundedAmount: refunded, status: 'refunded', refundedAt: now }
          : { refundedAmount: refunded },
        event: {
          ...event(full ? 'refunded' : 'captured'),
          type: 'refunded',
          refundId: outcome.refundId,
          amount: outcome.amount,
        },
      };
    }
  }
}

/**
 * The status a history leads to (SC-004). Throws if the history is not a valid
 * chain: it must start with `created` and each entry must start where the
 * previous one ended.
 */
export function replayStatus(
  events: readonly Pick<NewPaymentEvent, 'type' | 'fromStatus' | 'toStatus'>[],
): PaymentStatus {
  const [first, ...rest] = events;
  if (first?.type !== 'created' || first.fromStatus !== null) {
    throw new Error('A history must start with a created event');
  }
  let status = first.toStatus;
  for (const entry of rest) {
    if (entry.fromStatus !== status) {
      throw new Error(
        `History breaks: ${entry.type} from ${entry.fromStatus} after ${status}`,
      );
    }
    status = entry.toStatus;
  }
  return status;
}

/** The refunded amount a history leads to (SC-004 of feature 006). */
export function replayRefundedAmount(
  events: readonly Pick<NewPaymentEvent, 'type' | 'amount'>[],
): number {
  return events
    .filter((entry) => entry.type === 'refunded')
    .reduce((sum, entry) => sum + (entry.amount ?? 0), 0);
}
