/**
 * Test payment methods (research R4). No card data is ever accepted: the token
 * chooses what the simulated provider does with the authorization.
 */
export const TEST_PAYMENT_METHODS = [
  'pm_test_success',
  'pm_test_declined',
  'pm_test_insufficient_funds',
  'pm_test_provider_unavailable',
  'pm_test_flaky',
  'pm_test_timeout',
  // Feature 006: authorize and capture like pm_test_success; only refunds differ.
  'pm_test_refund_declined',
  'pm_test_refund_unavailable',
  'pm_test_refund_timeout',
] as const;

export type TestPaymentMethod = (typeof TEST_PAYMENT_METHODS)[number];

export type DeclineCode = 'card_declined' | 'insufficient_funds';

export type TokenBehavior =
  | { kind: 'authorize' }
  | { kind: 'decline'; code: DeclineCode }
  /** Every call is unavailable; nothing is recorded. */
  | { kind: 'unavailable' }
  /** The first call for a key is unavailable; later calls authorize. */
  | { kind: 'flaky' }
  /** Authorizes and records at once, but the first answer arrives too late. */
  | { kind: 'timeout' };

const BEHAVIORS: Record<TestPaymentMethod, TokenBehavior> = {
  pm_test_success: { kind: 'authorize' },
  pm_test_declined: { kind: 'decline', code: 'card_declined' },
  pm_test_insufficient_funds: { kind: 'decline', code: 'insufficient_funds' },
  pm_test_provider_unavailable: { kind: 'unavailable' },
  pm_test_flaky: { kind: 'flaky' },
  pm_test_timeout: { kind: 'timeout' },
  pm_test_refund_declined: { kind: 'authorize' },
  pm_test_refund_unavailable: { kind: 'authorize' },
  pm_test_refund_timeout: { kind: 'authorize' },
};

/** What the simulated provider does with a refund of a payment made with a token. */
export type RefundBehavior = 'refund' | 'decline' | 'unavailable' | 'timeout';

const REFUND_BEHAVIORS: Partial<Record<TestPaymentMethod, RefundBehavior>> = {
  pm_test_refund_declined: 'decline',
  pm_test_refund_unavailable: 'unavailable',
  pm_test_refund_timeout: 'timeout',
};

/** Every other token refunds normally (research R4 of feature 006). */
export const refundBehaviorOf = (token: string): RefundBehavior =>
  isTestPaymentMethod(token) ? (REFUND_BEHAVIORS[token] ?? 'refund') : 'refund';

export const isTestPaymentMethod = (
  value: string,
): value is TestPaymentMethod =>
  (TEST_PAYMENT_METHODS as readonly string[]).includes(value);

export const behaviorOf = (token: TestPaymentMethod): TokenBehavior =>
  BEHAVIORS[token];
