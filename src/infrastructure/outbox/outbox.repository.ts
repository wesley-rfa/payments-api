import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

/** How long a relay owns the rows it claimed; after that another relay may take them. */
export const OUTBOX_LEASE_MS = 30_000;
const LAST_ERROR_MAX = 500;

export interface ClaimedEvent {
  id: string;
  type: string;
  schemaVersion: number;
  merchantId: string;
  sequence: number;
  occurredAt: Date;
  payload: Record<string, unknown>;
  correlationId: string | null;
  attempts: number;
}

export const truncateError = (error: string): string =>
  error.length > LAST_ERROR_MAX
    ? `${error.slice(0, LAST_ERROR_MAX - 1)}…`
    : error;

/**
 * The relay's statements on `outbox_events` (research R4). Each is one short
 * statement: no row lock or pooled connection is held while publishing.
 */
@Injectable()
export class OutboxRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Claims up to `limit` waiting events, oldest first, with a lease. `SKIP
   * LOCKED` makes concurrent relays claim disjoint rows.
   */
  async claim(
    limit: number,
    leaseMs = OUTBOX_LEASE_MS,
  ): Promise<ClaimedEvent[]> {
    const rows = await this.prisma.$queryRaw<ClaimedEvent[]>`
      UPDATE outbox_events
      SET locked_until = now() + make_interval(secs => ${leaseMs / 1000}::double precision)
      WHERE id IN (
        SELECT id FROM outbox_events
        WHERE published_at IS NULL
          AND next_attempt_at <= now()
          AND (locked_until IS NULL OR locked_until < now())
        ORDER BY id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, type, schema_version AS "schemaVersion", merchant_id AS "merchantId",
                sequence, occurred_at AS "occurredAt", payload,
                correlation_id AS "correlationId", attempts`;
    return rows.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  async markPublished(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.$executeRaw`
      UPDATE outbox_events SET published_at = now(), locked_until = NULL
      WHERE id = ANY(${ids}::uuid[])`;
  }

  /** A rejected publication: one more attempt, retried after `backoffMs`. */
  async markFailed(
    id: string,
    error: string,
    backoffMs: number,
  ): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE outbox_events
      SET attempts = attempts + 1,
          next_attempt_at = now() + make_interval(secs => ${backoffMs / 1000}::double precision),
          last_error = ${truncateError(error)},
          locked_until = NULL
      WHERE id = ${id}::uuid`;
  }

  /** Gives rows back without counting an attempt (the broker said nothing about them). */
  async release(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    await this.prisma.$executeRaw`
      UPDATE outbox_events SET locked_until = NULL
      WHERE id = ANY(${ids}::uuid[])`;
  }

  /** Deletes up to `limit` events published before `before`; never unpublished ones. */
  purgePublished(before: Date, limit: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM outbox_events WHERE id IN (
        SELECT id FROM outbox_events
        WHERE published_at IS NOT NULL AND published_at < ${before}
        LIMIT ${limit})`;
  }

  /** Deletes up to `limit` inbox records older than `before`. */
  purgeProcessed(before: Date, limit: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM processed_events WHERE (consumer, event_id) IN (
        SELECT consumer, event_id FROM processed_events
        WHERE processed_at < ${before}
        LIMIT ${limit})`;
  }
}
