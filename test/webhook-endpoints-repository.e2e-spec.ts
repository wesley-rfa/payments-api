import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { WebhookEndpointRepository } from '../src/modules/webhooks/domain/ports.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

describe('Webhook endpoint repository (e2e, feature 005)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let repo: WebhookEndpointRepository;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    repo = app.get(WebhookEndpointRepository);
  });
  afterAll(() => app.close());

  const newMerchant = async () =>
    (
      await prisma.merchant.create({
        data: { name: 'Hooks', email: uniqueEmail('hooks') },
      })
    ).id;
  const input = { url: 'https://shop.example/hooks', eventTypes: ['*'] };
  const encrypt = (id: string) => `v1.test.${id}.x`;

  it('keeps the limit when two creations arrive at the same time', async () => {
    const merchantId = await newMerchant();
    for (let i = 0; i < 9; i += 1)
      await repo.create(merchantId, input, 10, encrypt);
    const results = await Promise.all([
      repo.create(merchantId, input, 10, encrypt),
      repo.create(merchantId, input, 10, encrypt),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(
      await prisma.webhookEndpoint.count({
        where: { merchantId, deletedAt: null },
      }),
    ).toBe(10);
  });

  it('gives the endpoint its own id for the secret, and deleted ones free a place', async () => {
    const merchantId = await newMerchant();
    const created = (await repo.create(merchantId, input, 1, encrypt))!;
    const row = await prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.secretCiphertext).toBe(encrypt(created.id));
    expect(await repo.create(merchantId, input, 1, encrypt)).toBeNull();
    expect(await repo.delete(merchantId, created.id)).toBe(true);
    expect(await repo.create(merchantId, input, 1, encrypt)).not.toBeNull();
  });

  it('wipes the secret and cancels pending deliveries on delete, and hides the endpoint', async () => {
    const merchantId = await newMerchant();
    const created = (await repo.create(merchantId, input, 10, encrypt))!;
    const delivery = (status: string) =>
      prisma.webhookDelivery.create({
        data: {
          endpointId: created.id,
          merchantId,
          eventId: randomUUID(),
          eventType: 'payment.created',
          body: '{}',
          status,
          ...(status === 'delivered' ? { deliveredAt: new Date() } : {}),
        },
      });
    const pending = await delivery('pending');
    const delivered = await delivery('delivered');
    await repo.delete(merchantId, created.id);
    const row = await prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.secretCiphertext).toBe('');
    expect(row.deletedAt).not.toBeNull();
    const statuses = await prisma.webhookDelivery.findMany({
      where: { id: { in: [pending.id, delivered.id] } },
      orderBy: { id: 'asc' },
    });
    expect(statuses.map((d) => d.status)).toEqual(['canceled', 'delivered']);
    expect(await repo.find(merchantId, created.id)).toBeNull();
    expect(
      await repo.update(merchantId, created.id, { status: 'disabled' }),
    ).toBeNull();
    expect(await repo.delete(merchantId, created.id)).toBe(false);
  });

  it('scopes every operation by merchant', async () => {
    const owner = await newMerchant();
    const other = await newMerchant();
    const created = (await repo.create(owner, input, 10, encrypt))!;
    expect(await repo.find(other, created.id)).toBeNull();
    expect(
      await repo.update(other, created.id, { status: 'disabled' }),
    ).toBeNull();
    expect(await repo.rotateSecret(other, created.id, encrypt)).toBeNull();
    expect(await repo.delete(other, created.id)).toBe(false);
    expect(await repo.list(other, null, 10)).toEqual([]);
  });
});
