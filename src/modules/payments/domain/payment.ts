import type { Currency } from './money.js';

/** Feature 003 adds authorized, captured, failed, canceled and refunded. */
export type PaymentStatus =
  'pending' | 'authorized' | 'captured' | 'failed' | 'canceled';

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
  createdAt: Date;
  updatedAt: Date;
}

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
