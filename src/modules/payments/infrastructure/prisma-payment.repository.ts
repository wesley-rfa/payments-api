import { Injectable } from '@nestjs/common';
import type { Payment as PaymentRow } from '../../../generated/prisma/client.js';
import { isUniqueViolation } from '../../../infrastructure/prisma/prisma-errors.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { Currency } from '../domain/money.js';
import type {
  FailureCode,
  Metadata,
  NewPayment,
  Payment,
} from '../domain/payment.js';
import { PaymentRepository } from '../domain/ports.js';

const IDEMPOTENCY_INDEX = 'payments_merchant_id_idempotency_key_key';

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
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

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
      const row = await this.prisma.payment.create({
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
      return { payment: toPayment(row), created: true };
    } catch (error) {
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
}
