import { AppException } from '../../../shared/errors/app.exception.js';
import type { Payment } from '../domain/payment.js';
import { InvalidTransitionError } from '../domain/payment-state-machine.js';
import {
  type ProviderPayment,
  ProviderUnavailableError,
} from '../domain/ports.js';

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
    return new AppException(
      'PAYMENT_INVALID_TRANSITION',
      { currentStatus: error.currentStatus, action: error.action },
      { cause: error },
    );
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
