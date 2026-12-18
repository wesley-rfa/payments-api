import { randomUUID } from 'node:crypto';
import type { Payment } from '../domain/payment.js';
import {
  canTransition,
  InvalidTransitionError,
  transition,
} from '../domain/payment-state-machine.js';
import {
  type RefundFinish,
  type RefundLease,
  RefundRepository,
  type RefundReservation,
} from '../domain/ports.js';
import {
  amountToRefund,
  type Refund,
  type RefundRequest,
  refundableAmount,
  sameRefundRequest,
} from '../domain/refund.js';

/** Refunds in memory, with the rules of the Prisma repository (unit tests only). */
export class MemoryRefunds extends RefundRepository {
  readonly rows: (Refund & { leaseToken: string | null; key: string })[] = [];
  /** Throws instead of finishing, to simulate a busy lock or a failure. */
  failFinish: Error | null = null;

  constructor(public payment: Payment) {
    super();
  }

  reserve(
    merchantId: string,
    paymentId: string,
    idempotencyKey: string,
    request: RefundRequest,
  ): Promise<RefundReservation> {
    const payment = this.payment;
    if (payment.id !== paymentId || payment.merchantId !== merchantId) {
      return Promise.resolve({ kind: 'payment_not_found' });
    }
    const byKey = this.rows.find(
      (r) => r.merchantId === merchantId && r.key === idempotencyKey,
    );
    if (byKey) {
      return Promise.resolve(
        sameRefundRequest(byKey, paymentId, request)
          ? { kind: 'existing', refund: this.view(byKey) }
          : { kind: 'key_mismatch' },
      );
    }
    if (!canTransition(payment.status, 'refund')) {
      return Promise.reject(
        new InvalidTransitionError(payment.status, 'refund'),
      );
    }
    const pending = this.rows
      .filter((r) => r.status === 'pending')
      .reduce((sum, r) => sum + r.amount, 0);
    let amount: number;
    try {
      amount = amountToRefund(request, refundableAmount(payment, pending));
    } catch (error) {
      return Promise.reject(error);
    }
    const now = new Date();
    const leaseToken = randomUUID();
    const row = {
      id: randomUUID(),
      paymentId,
      merchantId,
      amount,
      currency: payment.currency,
      status: 'pending' as const,
      reason: request.reason ?? null,
      requestedAmount: request.amount ?? null,
      failureCode: null,
      providerReference: null,
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now,
      succeededAt: null,
      failedAt: null,
      leaseToken,
      key: idempotencyKey,
    };
    this.rows.push(row);
    return Promise.resolve({
      kind: 'reserved',
      refund: this.view(row),
      leaseToken,
    });
  }

  finish(lease: RefundLease, outcome: RefundFinish): Promise<Refund> {
    if (this.failFinish) return Promise.reject(this.failFinish);
    const row = this.rows.find((r) => r.id === lease.refund.id)!;
    if (row.status !== 'pending' || row.leaseToken !== lease.leaseToken) {
      return Promise.resolve(this.view(row));
    }
    const now = new Date();
    row.attempts += 1;
    row.leaseToken = null;
    if (outcome.kind === 'succeed') {
      Object.assign(row, {
        status: 'succeeded',
        succeededAt: now,
        providerReference: outcome.providerReference,
      });
      const { changes } = transition(
        this.payment,
        { action: 'refund', refundId: row.id, amount: row.amount },
        now,
      );
      this.payment = { ...this.payment, ...changes };
    } else if (outcome.kind === 'retry') {
      row.lastError = outcome.lastError;
    } else if (outcome.kind === 'fail') {
      Object.assign(row, {
        status: 'failed',
        failureCode: outcome.failureCode,
        failedAt: now,
      });
    }
    return Promise.resolve(this.view(row));
  }

  claimDue(): Promise<RefundLease[]> {
    return Promise.resolve([]);
  }

  findById(merchantId: string, id: string): Promise<Refund | null> {
    const row = this.rows.find(
      (r) => r.id === id && r.merchantId === merchantId,
    );
    return Promise.resolve(row ? this.view(row) : null);
  }

  listForPayment(): Promise<Refund[] | null> {
    return Promise.resolve([...this.rows].reverse().map((r) => this.view(r)));
  }

  private view(
    row: Refund & { leaseToken: string | null; key: string },
  ): Refund {
    const { leaseToken: _lease, key: _key, ...refund } = row;
    return { ...refund };
  }
}
