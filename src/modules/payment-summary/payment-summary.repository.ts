import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infrastructure/prisma/prisma.service.js';
import {
  type SummaryCurrency,
  type SummaryEntry,
  type SummaryStatus,
  UnusableEventError,
} from './summary-entry.js';

export interface SummaryRow {
  currency: SummaryCurrency;
  status: SummaryStatus;
  count: number;
  amount: number;
  /** Sum of succeeded refunds of the group's payments (feature 006). */
  refundedAmount: number;
}

@Injectable()
export class PaymentSummaryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Keeps the newest state of the payment: a newer event replaces it, an older
   * or repeated one changes nothing, so arrival order never matters (FR-010).
   */
  async apply(
    tx: Prisma.TransactionClient,
    entry: SummaryEntry,
  ): Promise<void> {
    const changed = await tx.$executeRaw`
      INSERT INTO payment_summary_entries
        (payment_id, merchant_id, currency, amount, status, refunded_amount, sequence, updated_at)
      VALUES (${entry.paymentId}::uuid, ${entry.merchantId}::uuid, ${entry.currency},
              ${entry.amount}::bigint, ${entry.status}::payment_status,
              ${entry.refundedAmount}::bigint, ${entry.sequence}, now())
      ON CONFLICT (payment_id) DO UPDATE
      SET status = EXCLUDED.status, sequence = EXCLUDED.sequence, amount = EXCLUDED.amount,
          refunded_amount = EXCLUDED.refunded_amount,
          currency = EXCLUDED.currency, updated_at = EXCLUDED.updated_at
      WHERE payment_summary_entries.sequence < EXCLUDED.sequence
        AND payment_summary_entries.merchant_id = EXCLUDED.merchant_id`;
    if (changed > 0) return;
    const existing = await tx.paymentSummaryEntry.findUnique({
      where: { paymentId: entry.paymentId },
      select: { merchantId: true },
    });
    if (existing && existing.merchantId !== entry.merchantId)
      throw new UnusableEventError('the payment belongs to another merchant');
  }

  /** Count and amount per currency and status, for one merchant only. */
  async summaryFor(merchantId: string): Promise<SummaryRow[]> {
    const rows = await this.prisma.$queryRaw<
      {
        currency: SummaryCurrency;
        status: SummaryStatus;
        count: bigint;
        amount: bigint;
        refundedAmount: bigint;
      }[]
    >`SELECT currency, status::text AS status, count(*) AS count, sum(amount)::bigint AS amount,
             sum(refunded_amount)::bigint AS "refundedAmount"
      FROM payment_summary_entries
      WHERE merchant_id = ${merchantId}::uuid
      GROUP BY currency, status
      ORDER BY currency, status`;
    return rows.map((row) => {
      // Above 2^53 minor units the total cannot be a JSON number (out of scope).
      if (
        row.amount > BigInt(Number.MAX_SAFE_INTEGER) ||
        row.refundedAmount > BigInt(Number.MAX_SAFE_INTEGER)
      )
        throw new Error('Summary amount exceeds the safe integer range');
      return {
        currency: row.currency,
        status: row.status,
        count: Number(row.count),
        amount: Number(row.amount),
        refundedAmount: Number(row.refundedAmount),
      };
    });
  }
}
