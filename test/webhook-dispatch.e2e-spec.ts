import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { WebhookEndpointRepository } from '../src/modules/webhooks/domain/ports.js';
import {
  deliveryBody,
  WebhookDispatchConsumer,
} from '../src/modules/webhooks/infrastructure/webhook-dispatch.consumer.js';
import type { EventEnvelope } from '../src/shared/events/event-envelope.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

describe('Webhook dispatch (e2e, feature 005 research R3)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let endpoints: WebhookEndpointRepository;
  let dispatcher: WebhookDispatchConsumer;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    endpoints = app.get(WebhookEndpointRepository);
    dispatcher = app.get(WebhookDispatchConsumer);
  });
  afterAll(() => app.close());

  const newMerchant = async () =>
    (
      await prisma.merchant.create({
        data: { name: 'Dispatch', email: uniqueEmail('dispatch') },
      })
    ).id;
  const endpoint = async (merchantId: string, eventTypes = ['*']) =>
    (await endpoints.create(
      merchantId,
      { url: 'https://shop.example/hooks', eventTypes },
      10,
      (id) => `v1.test.${id}.x`,
    ))!;
  const paymentEvent = (
    merchantId: string,
    type = 'payment.created',
    occurredAt = new Date(),
  ) =>
    ({
      id: randomUUID(),
      type,
      version: 1,
      occurredAt: occurredAt.toISOString(),
      merchantId,
      sequence: 1,
      paymentId: randomUUID(),
    }) satisfies EventEnvelope;
  const deliveriesOf = (eventId: string) =>
    prisma.webhookDelivery.findMany({
      where: { eventId },
      orderBy: { endpointId: 'asc' },
    });

  it('creates one pending delivery per subscribed, enabled endpoint of the merchant', async () => {
    const merchantId = await newMerchant();
    const all = await endpoint(merchantId);
    const captured = await endpoint(merchantId, ['payment.captured']);
    const created = await endpoint(merchantId, [
      'payment.created',
      'payment.failed',
    ]);
    const disabled = await endpoint(merchantId);
    await endpoints.update(merchantId, disabled.id, { status: 'disabled' });
    const deleted = await endpoint(merchantId);
    await endpoints.delete(merchantId, deleted.id);
    const foreign = await endpoint(await newMerchant());

    const event = paymentEvent(merchantId);
    expect(await dispatcher.process(event, { correlationId: 'req-77' })).toBe(
      'processed',
    );

    const rows = await deliveriesOf(event.id);
    expect(rows.map((d) => d.endpointId).sort()).toEqual(
      [all.id, created.id].sort(),
    );
    for (const row of rows) {
      expect(row).toMatchObject({
        merchantId,
        eventType: 'payment.created',
        status: 'pending',
        attempts: 0,
        correlationId: 'req-77',
        body: deliveryBody(event),
      });
    }
    expect(rows.map((d) => d.endpointId)).not.toContain(captured.id);
    expect(rows.map((d) => d.endpointId)).not.toContain(foreign.id);
  });

  it('gives nothing to an endpoint registered after the event happened', async () => {
    const merchantId = await newMerchant();
    const event = paymentEvent(
      merchantId,
      'payment.created',
      new Date(Date.now() - 60_000),
    );
    await endpoint(merchantId);
    await dispatcher.process(event);
    expect(await deliveriesOf(event.id)).toEqual([]);
  });

  it('applies a repeated event once', async () => {
    const merchantId = await newMerchant();
    await endpoint(merchantId);
    const event = paymentEvent(merchantId);
    const results = await Promise.all([
      dispatcher.process(event),
      dispatcher.process(event),
    ]);
    expect([...results].sort()).toEqual(['duplicate', 'processed']);
    expect(await deliveriesOf(event.id)).toHaveLength(1);
  });

  it('never leaves a pending delivery for an endpoint deleted during dispatch', async () => {
    for (let i = 0; i < 10; i += 1) {
      const merchantId = await newMerchant();
      const target = await endpoint(merchantId);
      const event = paymentEvent(merchantId);
      await Promise.all([
        dispatcher.process(event),
        endpoints.delete(merchantId, target.id),
      ]);
      expect(
        await prisma.webhookDelivery.count({
          where: { endpointId: target.id, status: 'pending' },
        }),
      ).toBe(0);
    }
  });
});
