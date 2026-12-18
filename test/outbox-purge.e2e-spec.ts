import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { OutboxPurgeJob } from '../src/infrastructure/outbox/outbox.purge.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

describe('Event retention (e2e, feature 004)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  it('deletes old published events and inbox records, and keeps unpublished events', async () => {
    const merchant = await prisma.merchant.create({
      data: { name: 'Retention', email: uniqueEmail('retention') },
    });
    const days = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
    const event = (publishedAt: Date | null, occurredAt: Date) =>
      prisma.outboxEvent.create({
        data: {
          type: 'payment.created',
          schemaVersion: 1,
          aggregateType: 'payment',
          aggregateId: randomUUID(),
          merchantId: merchant.id,
          sequence: 1,
          payload: {},
          occurredAt,
          publishedAt,
        },
      });
    const oldPublished = await event(days(8), days(8));
    const recentPublished = await event(days(1), days(1));
    const oldUnpublished = await event(null, days(30));
    const oldInbox = randomUUID();
    const recentInbox = randomUUID();
    await prisma.processedEvent.createMany({
      data: [
        { consumer: 'retention.test', eventId: oldInbox, processedAt: days(8) },
        {
          consumer: 'retention.test',
          eventId: recentInbox,
          processedAt: days(1),
        },
      ],
    });

    const purged = await app.get(OutboxPurgeJob).run();
    expect(purged.events).toBeGreaterThanOrEqual(1);
    expect(purged.processed).toBeGreaterThanOrEqual(1);

    const left = await prisma.outboxEvent.findMany({
      where: {
        id: { in: [oldPublished.id, recentPublished.id, oldUnpublished.id] },
      },
      select: { id: true },
    });
    expect(left.map((r) => r.id).sort()).toEqual(
      [recentPublished.id, oldUnpublished.id].sort(),
    );
    const inbox = await prisma.processedEvent.findMany({
      where: { consumer: 'retention.test' },
      select: { eventId: true },
    });
    expect(inbox.map((r) => r.eventId)).toEqual([recentInbox]);
  });
});
