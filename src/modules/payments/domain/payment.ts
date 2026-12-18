import type { Currency } from './money.js';

/** The lifecycle of features 003 and 006. */
export type PaymentStatus =
  'pending' | 'authorized' | 'captured' | 'failed' | 'canceled' | 'refunded';

/** Why the provider declined an authorization. */
export type FailureCode = 'card_declined' | 'insufficient_funds';

export type Metadata = Record<string, string>;

export interface Payment {
  id: string;
  merchantId: string;
  amount: number;
  currency: Currency;
  status: PaymentStatus;
  description: string | null;
  metadata: Metadata;
  idempotencyKey: string;
  /** The payment method the provider recorded for the authorization attempt. */
  paymentMethod: string | null;
  /** The provider's id for the authorization (internal, never shown). */
  providerReference: string | null;
  failureCode: FailureCode | null;
  authorizedAt: Date | null;
  capturedAt: Date | null;
  failedAt: Date | null;
  canceledAt: Date | null;
  /** Sum of succeeded refunds, in minor units (feature 006). */
  refundedAmount: number;
  refundedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The lifecycle fields of a payment that has not reached the provider yet. */
export const NOT_YET_PROCESSED = {
  paymentMethod: null,
  providerReference: null,
  failureCode: null,
  authorizedAt: null,
  capturedAt: null,
  failedAt: null,
  canceledAt: null,
  refundedAmount: 0,
  refundedAt: null,
} as const satisfies Partial<Payment>;

/** What a merchant asks for; omitted fields are normalized by `newPayment`. */
export interface PaymentRequest {
  amount: number;
  currency: Currency;
  description?: string | null;
  metadata?: Metadata;
}

export interface NewPayment {
  amount: number;
  currency: Currency;
  status: PaymentStatus;
  description: string | null;
  metadata: Metadata;
}

/** Every payment starts pending (FR-002). */
export function newPayment(request: PaymentRequest): NewPayment {
  return {
    amount: request.amount,
    currency: request.currency,
    status: 'pending',
    description: request.description ?? null,
    metadata: request.metadata ?? {},
  };
}

/**
 * Whether an existing payment was created by the same request (research R5):
 * the key is bound to its payment forever, so a retry must describe it exactly.
 */
export function samePaymentRequest(
  existing: Payment,
  request: PaymentRequest,
): boolean {
  const wanted = newPayment(request);
  return (
    existing.amount === wanted.amount &&
    existing.currency === wanted.currency &&
    existing.description === wanted.description &&
    sameMetadata(existing.metadata, wanted.metadata)
  );
}

function sameMetadata(a: Metadata, b: Metadata): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
  );
}
