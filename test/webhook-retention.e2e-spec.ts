import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { WebhookRetentionJob } from '../src/modules/webhooks/application/webhook-retention.job.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

describe('Webhook delivery retention (e2e, feature 005)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  it('deletes finished deliveries older than 30 days, keeps the rest, and cancels orphans', async () => {
    const merchant = await prisma.merchant.create({
      data: { name: 'Retention', email: uniqueEmail('wh-retention') },
    });
    const endpoint = (deletedAt: Date | null) =>
      prisma.webhookEndpoint.create({
        data: {
          id: randomUUID(),
          merchantId: merchant.id,
          url: 'https://shop.example/hooks',
          eventTypes: ['*'],
          status: 'enabled',
          secretCiphertext: deletedAt ? '' : 'v1.a.b.c',
          deletedAt,
        },
      });
    const live = await endpoint(null);
    const gone = await endpoint(new Date());
    const days = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    const delivery = async (
      endpointId: string,
      status: string,
      updatedDaysAgo: number,
    ) => {
      const row = await prisma.webhookDelivery.create({
        data: {
          endpointId,
          merchantId: merchant.id,
          eventId: randomUUID(),
          eventType: 'payment.created',
          body: '{}',
          status,
          ...(status === 'delivered'
            ? { deliveredAt: days(updatedDaysAgo) }
            : {}),
          nextAttemptAt: new Date(Date.now() + 3_600_000),
        },
      });
      // @updatedAt sets the time on write: age the row with SQL.
      await prisma.$executeRaw`UPDATE webhook_deliveries SET updated_at = ${days(updatedDaysAgo)} WHERE id = ${row.id}::uuid`;
      return row.id;
    };
    const oldDelivered = await delivery(live.id, 'delivered', 31);
    const oldDead = await delivery(live.id, 'dead', 40);
    const recentDead = await delivery(live.id, 'dead', 29);
    const oldPending = await delivery(live.id, 'pending', 60);
    const orphan = await delivery(gone.id, 'pending', 1);

    const result = await app.get(WebhookRetentionJob).run();
    expect(result.purged).toBeGreaterThanOrEqual(2);
    expect(result.canceled).toBeGreaterThanOrEqual(1);

    const left = new Map(
      (
        await prisma.webhookDelivery.findMany({
          where: {
            id: { in: [oldDelivered, oldDead, recentDead, oldPending, orphan] },
          },
        })
      ).map((d) => [d.id, d.status]),
    );
    expect(left.has(oldDelivered)).toBe(false);
    expect(left.has(oldDead)).toBe(false);
    expect(left.get(recentDead)).toBe('dead');
    expect(left.get(oldPending)).toBe('pending');
    expect(left.get(orphan)).toBe('canceled');
  });
});
