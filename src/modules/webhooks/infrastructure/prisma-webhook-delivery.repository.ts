import { Injectable } from '@nestjs/common';
import type { WebhookDelivery as Row } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import {
  type AttemptRecord,
  type ClaimedDelivery,
  type ClaimOptions,
  WebhookDeliveryRepository,
} from '../domain/ports.js';
import type {
  DeliveryStatus,
  WebhookDelivery,
} from '../domain/webhook-delivery.js';

interface ClaimedRow {
  id: string;
  endpoint_id: string;
  merchant_id: string;
  event_id: string;
  event_type: string;
  body: string;
  correlation_id: string | null;
  attempts: number;
  url: string;
  secret_ciphertext: string;
  lease_token: string;
}

const toDelivery = (row: Row): WebhookDelivery => ({
  id: row.id,
  endpointId: row.endpointId,
  eventId: row.eventId,
  eventType: row.eventType,
  status: row.status as DeliveryStatus,
  attempts: row.attempts,
  nextAttemptAt: row.nextAttemptAt,
  lastAttemptAt: row.lastAttemptAt,
  lastStatusCode: row.lastStatusCode,
  lastError: row.lastError,
  deliveredAt: row.deliveredAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** A merchant's deliveries whose endpoint still exists. */
const visible = (merchantId: string) => ({
  merchantId,
  endpoint: { deletedAt: null },
});

const validStatus = (code: number | null) =>
  code !== null && code >= 100 && code <= 599 ? code : null;

@Injectable()
export class PrismaWebhookDeliveryRepository extends WebhookDeliveryRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async claim({
    limit,
    leaseMs,
    maxInFlightPerEndpoint,
  }: ClaimOptions): Promise<ClaimedDelivery[]> {
    if (limit <= 0) return [];
    const rows = await this.prisma.$transaction(async (tx) => {
      // Claims of all instances run one at a time (a short critical section),
      // so the count of active leases per endpoint is exact: the cap holds
      // across instances, not only inside one.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('webhook-deliveries:claim', 0))::text`;
      return tx.$queryRaw<ClaimedRow[]>`
        UPDATE webhook_deliveries d
        SET locked_until = now() + ${leaseMs} * interval '1 millisecond',
            lease_token = gen_random_uuid(),
            updated_at = now()
        FROM (
          SELECT r.id FROM (
            SELECT d2.id, d2.next_attempt_at,
                   row_number() OVER (PARTITION BY d2.endpoint_id ORDER BY d2.next_attempt_at, d2.id) AS rank,
                   (SELECT count(*) FROM webhook_deliveries f
                     WHERE f.endpoint_id = d2.endpoint_id AND f.status = 'pending'
                       AND f.locked_until > now()) AS active
            FROM webhook_deliveries d2
            JOIN webhook_endpoints e2 ON e2.id = d2.endpoint_id
            WHERE d2.status = 'pending'
              AND d2.next_attempt_at <= now()
              AND (d2.locked_until IS NULL OR d2.locked_until <= now())
              AND e2.status = 'enabled'
              AND e2.deleted_at IS NULL
          ) r
          WHERE r.rank + r.active <= ${maxInFlightPerEndpoint}
          ORDER BY r.next_attempt_at
          LIMIT ${limit}
        ) c, webhook_endpoints e
        WHERE d.id = c.id AND e.id = d.endpoint_id
          -- Checked again on the row itself: under READ COMMITTED a row changed
          -- after the subquery's snapshot (canceled by a delete, finished by a
          -- late result, rescheduled) is re-read here and skipped.
          AND d.status = 'pending'
          AND d.next_attempt_at <= now()
          AND (d.locked_until IS NULL OR d.locked_until <= now())
        RETURNING d.id::text, d.endpoint_id::text, d.merchant_id::text, d.event_id::text,
                  d.event_type, d.body, d.correlation_id, d.attempts, e.url,
                  e.secret_ciphertext, d.lease_token::text`;
    });
    return rows.map((row) => ({
      id: row.id,
      endpointId: row.endpoint_id,
      merchantId: row.merchant_id,
      eventId: row.event_id,
      eventType: row.event_type,
      body: row.body,
      correlationId: row.correlation_id,
      attempts: row.attempts,
      url: row.url,
      secretCiphertext: row.secret_ciphertext,
      leaseToken: row.lease_token,
    }));
  }

  async recordAttempt(
    id: string,
    leaseToken: string,
    record: AttemptRecord,
  ): Promise<boolean> {
    const { at, next } = record;
    const retryInMs = next.status === 'pending' ? next.retryInMs : 0;
    const updated = await this.prisma.$executeRaw`
      UPDATE webhook_deliveries
      SET attempts = attempts + 1,
          status = ${next.status},
          last_attempt_at = ${at},
          last_status_code = ${validStatus(record.statusCode)},
          last_error = ${record.error},
          delivered_at = ${next.status === 'delivered' ? at : null},
          next_attempt_at = CASE WHEN ${next.status} = 'pending'
                                 THEN ${at}::timestamptz + ${retryInMs} * interval '1 millisecond'
                                 ELSE next_attempt_at END,
          locked_until = NULL,
          lease_token = NULL,
          updated_at = now()
      WHERE id = ${id}::uuid AND lease_token = ${leaseToken}::uuid AND status = 'pending'`;
    return updated === 1;
  }

  async listForEndpoint(
    merchantId: string,
    endpointId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<WebhookDelivery[]> {
    const rows = await this.prisma.webhookDelivery.findMany({
      where: {
        ...visible(merchantId),
        endpointId,
        ...(beforeId ? { id: { lt: beforeId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit,
    });
    return rows.map(toDelivery);
  }

  async find(merchantId: string, id: string): Promise<WebhookDelivery | null> {
    const row = await this.prisma.webhookDelivery.findFirst({
      where: { id, ...visible(merchantId) },
    });
    return row ? toDelivery(row) : null;
  }

  async resend(
    merchantId: string,
    id: string,
  ): Promise<WebhookDelivery | null> {
    // One statement: two concurrent resends cannot both succeed, and a
    // delivery whose endpoint was deleted meanwhile is not revived.
    const updated = await this.prisma.$executeRaw`
      UPDATE webhook_deliveries d
      SET status = 'pending', attempts = 0, next_attempt_at = now(),
          locked_until = NULL, lease_token = NULL, delivered_at = NULL, updated_at = now()
      FROM webhook_endpoints e
      WHERE d.id = ${id}::uuid AND d.merchant_id = ${merchantId}::uuid
        AND d.status IN ('delivered', 'dead')
        AND e.id = d.endpoint_id AND e.deleted_at IS NULL`;
    return updated === 1 ? this.find(merchantId, id) : null;
  }

  purgeFinished(before: Date, limit: number): Promise<number> {
    return this.prisma.$executeRaw`
      DELETE FROM webhook_deliveries WHERE id IN (
        SELECT id FROM webhook_deliveries
        WHERE status <> 'pending' AND updated_at < ${before}
        LIMIT ${limit})
      AND status <> 'pending' AND updated_at < ${before}`;
  }

  cancelOrphaned(limit: number): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE webhook_deliveries
      SET status = 'canceled', locked_until = NULL, lease_token = NULL, updated_at = now()
      WHERE id IN (
        SELECT d.id FROM webhook_deliveries d
        JOIN webhook_endpoints e ON e.id = d.endpoint_id
        WHERE d.status = 'pending' AND e.deleted_at IS NOT NULL
        LIMIT ${limit})
      AND status = 'pending'`;
  }

  async release(leases: { id: string; leaseToken: string }[]): Promise<void> {
    for (const { id, leaseToken } of leases)
      await this.prisma.$executeRaw`
        UPDATE webhook_deliveries SET locked_until = NULL, lease_token = NULL, updated_at = now()
        WHERE id = ${id}::uuid AND lease_token = ${leaseToken}::uuid AND status = 'pending'`;
  }
}
