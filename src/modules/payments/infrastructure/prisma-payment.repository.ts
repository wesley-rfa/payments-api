import { Injectable } from '@nestjs/common';
import {
  TRANSITION_LOCK_TIMEOUT_MS,
  TRANSITION_TRANSACTION_TIMEOUT_MS,
} from '../../../config/env.schema.js';
import type {
  Payment as PaymentRow,
  PaymentEvent as PaymentEventRow,
  Prisma,
} from '../../../generated/prisma/client.js';
import {
  isBusyError,
  isUniqueViolation,
} from '../../../infrastructure/prisma/prisma-errors.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { currentRequestId } from '../../../shared/context/request-context.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { Currency } from '../domain/money.js';
import type {
  FailureCode,
  Metadata,
  NewPayment,
  Payment,
} from '../domain/payment.js';
import { buildPaymentEventRecord } from '../domain/payment-domain-event.js';
import {
  createdEvent,
  type NewPaymentEvent,
  type PaymentEvent,
} from '../domain/payment-event.js';
import { type LockedPayment, PaymentRepository } from '../domain/ports.js';

const IDEMPOTENCY_INDEX = 'payments_merchant_id_idempotency_key_key';

/**
 * Limits of a transition's transaction (research R5): the pool wait is bounded
 * first by the pool's own connection timeout (2 s); the lock wait and every
 * provider attempt fit inside the transaction timeout (checked at startup).
 */
export const TRANSITION_TRANSACTION_OPTIONS = {
  maxWait: 2_000,
  timeout: TRANSITION_TRANSACTION_TIMEOUT_MS,
  lockTimeoutMs: TRANSITION_LOCK_TIMEOUT_MS,
};

export const toPaymentEvent = (row: PaymentEventRow): PaymentEvent => ({
  id: row.id,
  paymentId: row.paymentId,
  type: row.type,
  fromStatus: row.fromStatus,
  toStatus: row.toStatus,
  failureCode: row.failureCode as FailureCode | null,
  refundId: row.refundId,
  amount: row.amount === null ? null : Number(row.amount),
  occurredAt: row.occurredAt,
  sequence: row.sequence,
});

export type Tx = Parameters<Parameters<PrismaService['$transaction']>[0]>[0];

/**
 * Records the domain event of a history entry in the outbox, in the caller's
 * transaction: the change, its history and its event commit together or not at
 * all (feature 004, research R1). The relay publishes it later.
 */
export async function recordEvent(
  tx: Tx,
  payment: Payment,
  entry: NewPaymentEvent,
  sequence: number,
): Promise<void> {
  const record = buildPaymentEventRecord(payment, entry, sequence);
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

/** The CHECK constraints keep amounts within safe integers and currencies known. */
export const toPayment = (row: PaymentRow): Payment => ({
  id: row.id,
  merchantId: row.merchantId,
  amount: Number(row.amount),
  currency: row.currency as Currency,
  status: row.status,
  description: row.description,
  metadata: row.metadata as Metadata,
  idempotencyKey: row.idempotencyKey,
  paymentMethod: row.paymentMethod,
  providerReference: row.providerReference,
  failureCode: row.failureCode as FailureCode | null,
  authorizedAt: row.authorizedAt,
  capturedAt: row.capturedAt,
  failedAt: row.failedAt,
  canceledAt: row.canceledAt,
  refundedAmount: Number(row.refundedAmount),
  refundedAt: row.refundedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/**
 * Runs `work` in one transaction holding the payment's row lock (feature 003,
 * research R2), with the transaction for other writes that must commit with
 * the transition, such as a refund's (feature 006).
 */
export async function inPaymentLock<T>(
  prisma: PrismaService,
  merchantId: string,
  id: string,
  work: (tx: Tx, locked: LockedPayment | null) => Promise<T>,
): Promise<T> {
  const { maxWait, timeout, lockTimeoutMs } = TRANSITION_TRANSACTION_OPTIONS;
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`;
        // Concurrent transitions of one payment wait here, then read the
        // state the previous one left (research R2).
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM payments
          WHERE id = ${id}::uuid AND merchant_id = ${merchantId}::uuid
          FOR UPDATE`;
        if (locked.length === 0) return work(tx, null);
        const current = toPayment(
          await tx.payment.findUniqueOrThrow({ where: { id } }),
        );
        return work(tx, {
          payment: current,
          apply: async ({ changes, event }) => {
            const { refundedAmount, ...rest } = changes;
            const updated = await tx.payment.update({
              where: { id },
              data: {
                ...rest,
                ...(refundedAmount === undefined
                  ? {}
                  : { refundedAmount: BigInt(refundedAmount) }),
              },
            });
            // The row lock serializes this payment's transitions, so the
            // next number is free (feature 004, research R2).
            const last = await tx.paymentEvent.aggregate({
              where: { paymentId: id },
              _max: { sequence: true },
            });
            const sequence = (last._max.sequence ?? 0) + 1;
            await tx.paymentEvent.create({
              data: {
                paymentId: id,
                merchantId,
                sequence,
                ...event,
                amount: event.amount === null ? null : BigInt(event.amount),
              },
            });
            const payment = toPayment(updated);
            await recordEvent(tx, payment, event, sequence);
            return payment;
          },
        });
      },
      { maxWait, timeout },
    );
  } catch (error) {
    if (isBusyError(error)) {
      throw new AppException(
        'SERVICE_UNAVAILABLE',
        {},
        { cause: error, retryAfterSeconds: 1 },
      );
    }
    throw error;
  }
}

@Injectable()
export class PrismaPaymentRepository extends PaymentRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(
    merchantId: string,
    idempotencyKey: string,
    payment: NewPayment,
  ): Promise<{ payment: Payment; created: boolean }> {
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.payment.create({
          data: {
            merchantId,
            idempotencyKey,
            amount: BigInt(payment.amount),
            currency: payment.currency,
            status: payment.status,
            description: payment.description,
            metadata: payment.metadata,
          },
        });
        const entry = createdEvent(created.createdAt);
        await tx.paymentEvent.create({
          data: { paymentId: created.id, merchantId, sequence: 1, ...entry },
        });
        await recordEvent(tx, toPayment(created), entry, 1);
        return created;
      });
      return { payment: toPayment(row), created: true };
    } catch (error) {
      // Outside the transaction on purpose: a failed insert aborts it (25P02).
      // The key already created a payment (a retry after a crash, or after the
      // replay record expired): return that payment instead of a second one.
      if (!isUniqueViolation(error, IDEMPOTENCY_INDEX)) throw error;
      const existing = await this.prisma.payment.findUniqueOrThrow({
        where: {
          merchantId_idempotencyKey: { merchantId, idempotencyKey },
        },
      });
      return { payment: toPayment(existing), created: false };
    }
  }

  async findById(merchantId: string, id: string): Promise<Payment | null> {
    const row = await this.prisma.payment.findFirst({
      where: { id, merchantId },
    });
    return row ? toPayment(row) : null;
  }

  async list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Payment[]> {
    // UUID v7 ids sort by creation time, so this is keyset pagination.
    const rows = await this.prisma.payment.findMany({
      where: { merchantId, ...(beforeId ? { id: { lt: beforeId } } : {}) },
      orderBy: { id: 'desc' },
      take: limit,
    });
    return rows.map(toPayment);
  }

  withLocked<T>(
    merchantId: string,
    id: string,
    work: (locked: LockedPayment | null) => Promise<T>,
  ): Promise<T> {
    return inPaymentLock(this.prisma, merchantId, id, (_tx, locked) =>
      work(locked),
    );
  }

  async listEvents(
    merchantId: string,
    paymentId: string,
    afterId: string | null,
    limit: number,
  ): Promise<PaymentEvent[] | null> {
    const owned = await this.prisma.payment.count({
      where: { id: paymentId, merchantId },
    });
    if (owned === 0) return null;
    // UUID v7 ids sort by time: oldest first, keyset after the cursor.
    const rows = await this.prisma.paymentEvent.findMany({
      where: {
        paymentId,
        merchantId,
        ...(afterId ? { id: { gt: afterId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
    });
    return rows.map(toPaymentEvent);
  }
}
