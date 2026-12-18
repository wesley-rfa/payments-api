import type { FailureCode, NewPayment, Payment } from './payment.js';
import type { PaymentEvent } from './payment-event.js';
import type { Transition } from './payment-state-machine.js';

/** A payment locked for one transition (research R2). */
export interface LockedPayment {
  /** The payment as it is now, read after the lock was taken. */
  readonly payment: Payment;
  /** Updates the payment and inserts its history entry, in the lock's transaction. */
  apply(transition: Transition): Promise<Payment>;
}

export abstract class PaymentRepository {
  /**
   * Inserts the payment with its `created` history entry, or returns the
   * merchant's existing payment for this idempotency key with `created: false`
   * (the key is unique per merchant).
   */
  abstract create(
    merchantId: string,
    idempotencyKey: string,
    payment: NewPayment,
  ): Promise<{ payment: Payment; created: boolean }>;

  /** The payment, only if it belongs to the merchant. */
  abstract findById(merchantId: string, id: string): Promise<Payment | null>;

  /** One merchant's payments, newest first, strictly older than `beforeId`. */
  abstract list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Payment[]>;

  /**
   * Runs `work` in one transaction while holding the payment's row lock.
   * `work` gets `null` when the payment does not exist for this merchant.
   * Lock, pool and transaction timeouts become `503 SERVICE_UNAVAILABLE`.
   */
  abstract withLocked<T>(
    merchantId: string,
    id: string,
    work: (locked: LockedPayment | null) => Promise<T>,
  ): Promise<T>;

  /**
   * The payment's history, oldest first, strictly after `afterId`; `null` when
   * the payment does not exist for this merchant.
   */
  abstract listEvents(
    merchantId: string,
    paymentId: string,
    afterId: string | null,
    limit: number,
  ): Promise<PaymentEvent[] | null>;
}

/** What the provider answered for an authorization. */
export type AuthorizeResult =
  | { outcome: 'succeeded'; reference: string; paymentMethod: string }
  | {
      outcome: 'declined';
      declineCode: FailureCode;
      reference: string;
      paymentMethod: string;
    };

/** The provider could not be reached or did not answer in time: nothing is known. */
export class ProviderUnavailableError extends Error {
  constructor(readonly reason: 'unavailable' | 'timeout') {
    super(`Payment provider ${reason}`);
    this.name = 'ProviderUnavailableError';
  }
}

/**
 * The provider refused the operation. With `settledAs`, the payment was
 * already finished there by a call whose answer never arrived (a capture or a
 * void that timed out), and the payment can be brought in line with it.
 * Without it, the two systems drifted apart.
 */
export class ProviderRejectedError extends Error {
  constructor(
    readonly reason: string,
    readonly settledAs?: 'captured' | 'voided',
  ) {
    super(`Payment provider rejected the operation: ${reason}`);
    this.name = 'ProviderRejectedError';
  }
}

export interface ProviderRefund {
  id: string;
  amount: number;
}

export type RefundResult =
  | { outcome: 'succeeded'; reference: string }
  | { outcome: 'declined'; reference: string };

export interface ProviderPayment {
  id: string;
  amount: number;
  currency: string;
}

/**
 * The payment provider, as the payments module sees it. Every call is
 * idempotent per payment and operation (research R4).
 */
export abstract class PaymentProvider {
  abstract authorize(
    payment: ProviderPayment,
    paymentMethod: string,
  ): Promise<AuthorizeResult>;

  abstract capture(payment: ProviderPayment): Promise<void>;

  /** Releases any authorization for the payment; a no-op when there is none. */
  abstract void(payment: ProviderPayment): Promise<void>;

  /**
   * Gives `refund.amount` of a captured payment back (feature 006). The key is
   * the refund's id, so retries of one refund never refund twice.
   */
  abstract refund(
    payment: ProviderPayment,
    refund: ProviderRefund,
  ): Promise<RefundResult>;
}
