import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  Prisma,
  Refund as RefundRow,
} from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { currentRequestId } from '../../../shared/context/request-context.js';
import type { Currency } from '../domain/money.js';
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
  type RefundFailureCode,
  type RefundReason,
  type RefundRequest,
  refundableAmount,
  type RefundStatus,
  sameRefundRequest,
} from '../domain/refund.js';
import { buildRefundEventRecord } from '../domain/refund-domain-event.js';
import { inPaymentLock, type Tx } from './prisma-payment.repository.js';

/** The CHECK constraints keep amounts within safe integers and values known. */
export const toRefund = (row: RefundRow): Refund => ({
  id: row.id,
  paymentId: row.paymentId,
  merchantId: row.merchantId,
  amount: Number(row.amount),
  currency: row.currency as Currency,
  status: row.status as RefundStatus,
  reason: row.reason as RefundReason | null,
  requestedAmount:
    row.requestedAmount === null ? null : Number(row.requestedAmount),
  failureCode: row.failureCode as RefundFailureCode | null,
  providerReference: row.providerReference,
  attempts: row.attempts,
  lastError: row.lastError,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  succeededAt: row.succeededAt,
  failedAt: row.failedAt,
});

/** Records a refund event in the outbox, in the caller's transaction. */
async function recordRefundEvent(
  tx: Tx,
  refund: Refund,
  occurredAt: Date,
): Promise<void> {
  const record = buildRefundEventRecord(refund, occurredAt);
  await tx.outboxEvent.create({
    data: {
      type: record.type,
      schemaVersion: record.schemaVersion,
      aggregateType: record.aggregateType,
      aggregateId: record.aggregateId,
      merchantId: record.merchantId,
      sequence: record.sequence,
      occurredAt: record.occurredAt,
      payload: record.payload as unknown as Prisma.InputJsonObject,
      correlationId: currentRequestId(),
    },
  });
}

/** Only the refund's own lease may end it (research R1, step 3). */
const leased = (lease: RefundLease) => ({
  id: lease.refund.id,
  status: 'pending',
  leaseToken: lease.leaseToken,
});

@Injectable()
export class PrismaRefundRepository extends RefundRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  reserve(
    merchantId: string,
    paymentId: string,
    idempotencyKey: string,
    request: RefundRequest,
    leaseMs: number,
  ): Promise<RefundReservation> {
    return inPaymentLock(
      this.prisma,
      merchantId,
      paymentId,
      async (tx, locked): Promise<RefundReservation> => {
        // An unknown or another merchant's payment is answered like any
        // unknown id, whatever the key (FR-017).
        if (!locked) return { kind: 'payment_not_found' };
        // Then the key: a repeated request is answered even after the
        // payment moved on (research R7).
        const byKey = await this.byKey(tx, merchantId, idempotencyKey);
        if (byKey) return this.answerFor(byKey, paymentId, request);
        const { payment } = locked;
        if (!canTransition(payment.status, 'refund')) {
          throw new InvalidTransitionError(payment.status, 'refund');
        }
        const pending = await tx.refund.aggregate({
          where: { paymentId, status: 'pending' },
          _sum: { amount: true },
        });
        const amount = amountToRefund(
          request,
          refundableAmount(payment, Number(pending._sum.amount ?? 0n)),
        );
        const leaseToken = randomUUID();
        // The unique key decides between two payments' requests with one key.
        const inserted = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO refunds
            (payment_id, merchant_id, amount, currency, status, reason,
             requested_amount, idempotency_key, locked_until, lease_token)
          VALUES (${paymentId}::uuid, ${merchantId}::uuid, ${amount}::bigint,
                  ${payment.currency}, 'pending', ${request.reason ?? null},
                  ${request.amount ?? null}::bigint, ${idempotencyKey},
                  now() + make_interval(secs => ${leaseMs / 1_000}::double precision),
                  ${leaseToken}::uuid)
          ON CONFLICT (merchant_id, idempotency_key) DO NOTHING
          RETURNING id`;
        if (inserted.length === 0) {
          const other = await this.byKey(tx, merchantId, idempotencyKey);
          return other
            ? this.answerFor(other, paymentId, request)
            : { kind: 'key_mismatch' };
        }
        const refund = toRefund(
          await tx.refund.findUniqueOrThrow({ where: { id: inserted[0].id } }),
        );
        await recordRefundEvent(tx, refund, refund.createdAt);
        return { kind: 'reserved', refund, leaseToken };
      },
    );
  }

  async finish(lease: RefundLease, outcome: RefundFinish): Promise<Refund> {
    if (outcome.kind === 'succeed') return this.succeed(lease, outcome);
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const changed = await tx.refund.updateMany({
        where: leased(lease),
        data:
          outcome.kind === 'fail'
            ? {
                status: 'failed',
                failureCode: outcome.failureCode,
                failedAt: now,
                lastError: outcome.lastError,
                attempts: { increment: 1 },
                lockedUntil: null,
                leaseToken: null,
                updatedAt: now,
              }
            : {
                attempts: { increment: 1 },
                lastError: outcome.lastError,
                nextAttemptAt: new Date(now.getTime() + outcome.delayMs),
                lockedUntil: null,
                leaseToken: null,
                updatedAt: now,
              },
      });
      const refund = toRefund(
        await tx.refund.findUniqueOrThrow({ where: { id: lease.refund.id } }),
      );
      if (changed.count === 1 && outcome.kind === 'fail') {
        await recordRefundEvent(tx, refund, now);
      }
      return refund;
    });
  }

  /** The refund, the payment, its history and both events commit together (research R5). */
  private succeed(
    lease: RefundLease,
    outcome: Extract<RefundFinish, { kind: 'succeed' }>,
  ): Promise<Refund> {
    const { refund: current } = lease;
    return inPaymentLock(
      this.prisma,
      current.merchantId,
      current.paymentId,
      async (tx, locked) => {
        const now = new Date();
        const changed = await tx.refund.updateMany({
          where: leased(lease),
          data: {
            status: 'succeeded',
            succeededAt: now,
            providerReference: outcome.providerReference,
            attempts: { increment: 1 },
            lastError: null,
            lockedUntil: null,
            leaseToken: null,
            updatedAt: now,
          },
        });
        const refund = toRefund(
          await tx.refund.findUniqueOrThrow({ where: { id: current.id } }),
        );
        if (changed.count === 0) return refund;
        if (!locked) throw new Error(`Payment ${current.paymentId} is gone`);
        await locked.apply(
          transition(
            locked.payment,
            { action: 'refund', refundId: refund.id, amount: refund.amount },
            now,
          ),
        );
        await recordRefundEvent(tx, refund, now);
        return refund;
      },
    );
  }

  async claimDue(limit: number, leaseMs: number): Promise<RefundLease[]> {
    const leaseToken = randomUUID();
    // Conditions repeated on the updated row: a row finished or claimed
    // between the subquery and the update is left alone (decision 059).
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE refunds
      SET locked_until = now() + make_interval(secs => ${leaseMs / 1_000}::double precision),
          lease_token = ${leaseToken}::uuid
      WHERE id IN (
        SELECT id FROM refunds
        WHERE status = 'pending' AND next_attempt_at <= now()
          AND (locked_until IS NULL OR locked_until <= now())
        ORDER BY next_attempt_at
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
        AND status = 'pending' AND next_attempt_at <= now()
        AND (locked_until IS NULL OR locked_until <= now())
      RETURNING id`;
    if (rows.length === 0) return [];
    const claimed = await this.prisma.refund.findMany({
      where: { id: { in: rows.map((row) => row.id) }, leaseToken },
      orderBy: { nextAttemptAt: 'asc' },
    });
    return claimed.map((row) => ({ refund: toRefund(row), leaseToken }));
  }

  async findById(merchantId: string, id: string): Promise<Refund | null> {
    const row = await this.prisma.refund.findFirst({
      where: { id, merchantId },
    });
    return row ? toRefund(row) : null;
  }

  async listForPayment(
    merchantId: string,
    paymentId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Refund[] | null> {
    const owned = await this.prisma.payment.count({
      where: { id: paymentId, merchantId },
    });
    if (owned === 0) return null;
    // UUID v7 ids sort by time: newest first, keyset before the cursor.
    const rows = await this.prisma.refund.findMany({
      where: {
        paymentId,
        merchantId,
        ...(beforeId ? { id: { lt: beforeId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit,
    });
    return rows.map(toRefund);
  }

  private async byKey(
    tx: Tx,
    merchantId: string,
    idempotencyKey: string,
  ): Promise<Refund | null> {
    const row = await tx.refund.findUnique({
      where: { merchantId_idempotencyKey: { merchantId, idempotencyKey } },
    });
    return row ? toRefund(row) : null;
  }

  private answerFor(
    refund: Refund,
    paymentId: string,
    request: RefundRequest,
  ): RefundReservation {
    return sameRefundRequest(refund, paymentId, request)
      ? { kind: 'existing', refund }
      : { kind: 'key_mismatch' };
  }
}
