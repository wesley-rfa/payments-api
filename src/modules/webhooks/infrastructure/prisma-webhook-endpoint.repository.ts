import { Injectable } from '@nestjs/common';
import type { WebhookEndpoint as Row } from '../../../generated/prisma/client.js';
import { isBusyError } from '../../../infrastructure/prisma/prisma-errors.js';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import {
  type EndpointChanges,
  type EndpointInput,
  WebhookEndpointRepository,
} from '../domain/ports.js';
import type {
  EndpointStatus,
  WebhookEndpoint,
} from '../domain/webhook-endpoint.js';

const toEndpoint = (row: Row): WebhookEndpoint => ({
  id: row.id,
  merchantId: row.merchantId,
  url: row.url,
  eventTypes: row.eventTypes,
  status: row.status as EndpointStatus,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const busy = (error: unknown) =>
  isBusyError(error)
    ? new AppException(
        'SERVICE_UNAVAILABLE',
        {},
        { cause: error, retryAfterSeconds: 1 },
      )
    : error;

@Injectable()
export class PrismaWebhookEndpointRepository extends WebhookEndpointRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(
    merchantId: string,
    input: EndpointInput,
    limit: number,
    encryptSecret: (endpointId: string) => string,
  ): Promise<WebhookEndpoint | null> {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('lock_timeout', '5000ms', true)`;
          // A lock per merchant without touching the merchants module's table
          // (constitution II): concurrent creations are counted one at a time.
          await tx.$queryRaw`
            SELECT pg_advisory_xact_lock(hashtextextended(${`webhook-endpoints:${merchantId}`}, 0))::text`;
          const count = await tx.webhookEndpoint.count({
            where: { merchantId, deletedAt: null },
          });
          if (count >= limit) return null;
          const [{ id }] = await tx.$queryRaw<
            [{ id: string }]
          >`SELECT uuidv7()::text AS id`;
          const row = await tx.webhookEndpoint.create({
            data: {
              id,
              merchantId,
              url: input.url,
              eventTypes: input.eventTypes,
              status: 'enabled',
              secretCiphertext: encryptSecret(id),
            },
          });
          return toEndpoint(row);
        },
        { maxWait: 5_000, timeout: 10_000 },
      );
    } catch (error) {
      throw busy(error);
    }
  }

  async list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<WebhookEndpoint[]> {
    const rows = await this.prisma.webhookEndpoint.findMany({
      where: {
        merchantId,
        deletedAt: null,
        ...(beforeId ? { id: { lt: beforeId } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit,
    });
    return rows.map(toEndpoint);
  }

  async find(merchantId: string, id: string): Promise<WebhookEndpoint | null> {
    const row = await this.prisma.webhookEndpoint.findFirst({
      where: { id, merchantId, deletedAt: null },
    });
    return row ? toEndpoint(row) : null;
  }

  async update(
    merchantId: string,
    id: string,
    changes: EndpointChanges,
  ): Promise<WebhookEndpoint | null> {
    const { count } = await this.prisma.webhookEndpoint.updateMany({
      where: { id, merchantId, deletedAt: null },
      data: changes,
    });
    return count === 0 ? null : this.find(merchantId, id);
  }

  async rotateSecret(
    merchantId: string,
    id: string,
    encryptSecret: (endpointId: string) => string,
  ): Promise<WebhookEndpoint | null> {
    const { count } = await this.prisma.webhookEndpoint.updateMany({
      where: { id, merchantId, deletedAt: null },
      data: { secretCiphertext: encryptSecret(id) },
    });
    return count === 0 ? null : this.find(merchantId, id);
  }

  async delete(merchantId: string, id: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // The row lock makes a dispatch that reads this endpoint FOR SHARE
        // either finish first (its delivery is canceled below) or see it deleted.
        const { count } = await tx.webhookEndpoint.updateMany({
          where: { id, merchantId, deletedAt: null },
          data: { deletedAt: new Date(), secretCiphertext: '' },
        });
        if (count === 0) return false;
        await tx.webhookDelivery.updateMany({
          where: { endpointId: id, status: 'pending' },
          data: { status: 'canceled', lockedUntil: null, leaseToken: null },
        });
        return true;
      });
    } catch (error) {
      throw busy(error);
    }
  }
}
