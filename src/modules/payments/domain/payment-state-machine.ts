import type { FailureCode, Payment, PaymentStatus } from './payment.js';
import type { NewPaymentEvent } from './payment-event.js';

/** What a merchant can ask a payment to do. */
export type PaymentAction = 'confirm' | 'capture' | 'cancel';

/**
 * The only allowed changes (research R1). `confirm` ends in `authorized` or
 * `failed` depending on the provider; the others have one target.
 */
const ALLOWED_FROM: Readonly<Record<PaymentAction, readonly PaymentStatus[]>> =
  {
    confirm: ['pending'],
    capture: ['authorized'],
    cancel: ['pending', 'authorized'],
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
  | { action: 'cancel' };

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
  payment: Pick<Payment, 'status'>,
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
