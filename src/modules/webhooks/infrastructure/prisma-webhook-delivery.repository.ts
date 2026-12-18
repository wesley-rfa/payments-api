import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import {
  type AttemptRecord,
  type ClaimedDelivery,
  type ClaimOptions,
  WebhookDeliveryRepository,
} from '../domain/ports.js';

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
}
