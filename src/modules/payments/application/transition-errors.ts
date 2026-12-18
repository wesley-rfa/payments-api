import { Logger } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { Payment } from '../domain/payment.js';
import {
  canTransition,
  InvalidTransitionError,
  transition,
} from '../domain/payment-state-machine.js';
import {
  type LockedPayment,
  type ProviderPayment,
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../domain/ports.js';

const logger = new Logger('PaymentReconciliation');

/** What the provider is told about a payment. */
export const toProviderPayment = (payment: Payment): ProviderPayment => ({
  id: payment.id,
  amount: payment.amount,
  currency: payment.currency,
});

/**
 * Domain and provider failures as API errors. A refusal by the provider
 * (`ProviderRejectedError`) is left as is: it means the two systems drifted
 * apart, so it is a 500 and is logged as unexpected.
 */
export function toTransitionError(error: unknown): unknown {
  if (error instanceof InvalidTransitionError) {
    const details = {
      currentStatus: error.currentStatus,
      action: error.action,
    };
    return new AppException('PAYMENT_INVALID_TRANSITION', details, {
      cause: error,
      details,
    });
  }
  if (error instanceof ProviderUnavailableError) {
    return new AppException(
      'PROVIDER_UNAVAILABLE',
      {},
      { cause: error, retryAfterSeconds: 1 },
    );
  }
  return error;
}

export type ProviderCall<T> =
  { done: true; value: T } | { done: false; reconciled: Payment };

/**
 * Calls the provider. If it refuses because the payment was already captured
 * or voided there (a capture or a void whose answer timed out earlier), the
 * payment is brought in line with the provider in the same transaction, and
 * the caller answers 409 with the new status (decision 045).
 */
export async function callProvider<T>(
  locked: LockedPayment,
  call: () => Promise<T>,
): Promise<ProviderCall<T>> {
  try {
    return { done: true, value: await call() };
  } catch (error) {
    if (!(error instanceof ProviderRejectedError) || !error.settledAs) {
      throw error;
    }
    const action = error.settledAs === 'captured' ? 'capture' : 'cancel';
    if (!canTransition(locked.payment.status, action)) throw error;
    logger.warn({
      msg: 'Payment reconciled with the provider',
      paymentId: locked.payment.id,
      from: locked.payment.status,
      settledAs: error.settledAs,
    });
    const reconciled = await locked.apply(
      transition(locked.payment, { action }, new Date()),
    );
    return { done: false, reconciled };
  }
}
