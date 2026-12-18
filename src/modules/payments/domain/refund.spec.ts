import {
  amountToRefund,
  type Refund,
  RefundExceedsRefundableError,
  refundableAmount,
  resolveAttempt,
  sameRefundRequest,
  toRefundSnapshot,
} from './refund.js';

const schedule = { maxAttempts: 3, baseMs: 1_000, maxMs: 4_000 };
const NOW = new Date('2026-12-18T12:00:00.000Z');

const refund = (fields: Partial<Refund> = {}): Refund => ({
  id: 'r-1',
  paymentId: 'p-1',
  merchantId: 'm-1',
  amount: 300,
  currency: 'BRL',
  status: 'pending',
  reason: null,
  requestedAmount: 300,
  failureCode: null,
  providerReference: null,
  attempts: 0,
  lastError: null,
  createdAt: NOW,
  updatedAt: NOW,
  succeededAt: null,
  failedAt: null,
  ...fields,
});

describe('refundableAmount', () => {
  it('subtracts succeeded and pending refunds from the captured amount', () => {
    expect(refundableAmount({ amount: 1_000, refundedAmount: 300 }, 200)).toBe(
      500,
    );
    expect(refundableAmount({ amount: 1_000, refundedAmount: 1_000 }, 0)).toBe(
      0,
    );
  });
});

describe('amountToRefund', () => {
  it('takes the requested amount, or everything left', () => {
    expect(amountToRefund({ amount: 100 }, 500)).toBe(100);
    expect(amountToRefund({ amount: 500 }, 500)).toBe(500);
    expect(amountToRefund({}, 500)).toBe(500);
  });

  it.each([
    [{ amount: 501 }, 500],
    [{}, 0],
    [{ amount: 1 }, 0],
  ])(
    'refuses %j with %i refundable, naming the refundable amount',
    (request, refundable) => {
      const error = (() => {
        try {
          amountToRefund(request, refundable);
        } catch (thrown) {
          return thrown;
        }
        throw new Error('expected a refusal');
      })();
      expect(error).toBeInstanceOf(RefundExceedsRefundableError);
      expect(error).toMatchObject({ refundableAmount: refundable });
    },
  );
});

describe('sameRefundRequest', () => {
  it('matches the same payment, requested amount and reason only', () => {
    const existing = refund({ requestedAmount: null, reason: 'duplicate' });
    expect(sameRefundRequest(existing, 'p-1', { reason: 'duplicate' })).toBe(
      true,
    );
    expect(
      sameRefundRequest(existing, 'p-1', { amount: 300, reason: 'duplicate' }),
    ).toBe(false);
    expect(sameRefundRequest(existing, 'p-1', {})).toBe(false);
    expect(sameRefundRequest(existing, 'p-2', { reason: 'duplicate' })).toBe(
      false,
    );
    expect(sameRefundRequest(existing, 'P-1', { reason: 'duplicate' })).toBe(
      true,
    );
  });
});

describe('resolveAttempt', () => {
  it('finishes on a definite answer', () => {
    expect(
      resolveAttempt(
        { kind: 'succeeded', providerReference: 'ref' },
        1,
        schedule,
      ),
    ).toEqual({
      kind: 'succeed',
      providerReference: 'ref',
    });
    expect(resolveAttempt({ kind: 'declined' }, 1, schedule)).toEqual({
      kind: 'fail',
      failureCode: 'refund_declined',
    });
  });

  it('retries an unknown outcome with backoff while attempts are left', () => {
    expect(
      resolveAttempt(
        { kind: 'unknown', reason: 'timeout' },
        2,
        schedule,
        false,
        () => 1,
      ),
    ).toEqual({
      kind: 'retry',
      delayMs: 2_000,
      lastError: 'timeout',
      needsAttention: false,
    });
  });

  it('gives up after the last attempt only when the provider did nothing', () => {
    expect(
      resolveAttempt({ kind: 'unknown', reason: 'unavailable' }, 3, schedule),
    ).toEqual({
      kind: 'fail',
      failureCode: 'provider_unavailable',
    });
  });

  it('never gives up after an earlier timeout, even if the last attempt was unavailable', () => {
    expect(
      resolveAttempt(
        { kind: 'unknown', reason: 'unavailable' },
        3,
        schedule,
        true,
        () => 1,
      ),
    ).toEqual({
      kind: 'retry',
      delayMs: 4_000,
      lastError: 'timeout',
      needsAttention: true,
    });
  });

  it('keeps a refund whose last attempt timed out pending at the longest wait', () => {
    expect(
      resolveAttempt(
        { kind: 'unknown', reason: 'timeout' },
        9,
        schedule,
        false,
        () => 1,
      ),
    ).toEqual({
      kind: 'retry',
      delayMs: 4_000,
      lastError: 'timeout',
      needsAttention: true,
    });
  });
});

describe('toRefundSnapshot', () => {
  it('shows what merchants see and hides internals', () => {
    const snapshot = toRefundSnapshot(
      refund({
        status: 'succeeded',
        succeededAt: NOW,
        providerReference: 'secret',
        attempts: 2,
      }),
    );
    expect(snapshot).toEqual({
      id: 'r-1',
      paymentId: 'p-1',
      amount: 300,
      currency: 'BRL',
      status: 'succeeded',
      reason: null,
      failureCode: null,
      createdAt: NOW.toISOString(),
      succeededAt: NOW.toISOString(),
      failedAt: null,
    });
  });
});
