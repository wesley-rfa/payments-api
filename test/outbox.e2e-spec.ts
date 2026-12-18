import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppConfigService } from '../src/config/app-config.service.js';
import { EventPublisher } from '../src/infrastructure/messaging/event-publisher.js';
import { OutboxRelay } from '../src/infrastructure/outbox/outbox.relay.js';
import { OutboxRepository } from '../src/infrastructure/outbox/outbox.repository.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { RabbitMqConnection } from '../src/infrastructure/rabbitmq/rabbitmq.connection.js';
import { FakeProviderService } from '../src/modules/fake-provider/fake-provider.service.js';
import { createTestApp } from './support/create-test-app.js';
import { type EventTap, openEventTap } from './support/event-tap.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import {
  confirmWith,
  createdPaymentId,
  PAYMENT_BODY,
  paymentAction,
} from './support/payments.js';

describe('Transactional outbox (e2e, feature 004)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let prisma: PrismaService;
  let tap: EventTap;
  let key: string;
  let merchantId: string;

  beforeAll(async () => {
    stack = await startIsolatedStack('outbox');
    app = await createTestApp(
      // No consumers: this file checks what the relay publishes, and its
      // synthetic rows (SC-006) are not real payment events.
      stack.env({
        PROVIDER_TIMEOUT_MS: '300',
        FAKE_PROVIDER_LATENCY_MS: '10',
        EVENT_CONSUMERS_ENABLED: 'false',
      }),
    );
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    tap = await openEventTap(stack.rabbitmqUrl);
    ({
      key,
      merchant: { id: merchantId },
    } = await onboardMerchant(http));
  }, 180_000);
  afterAll(async () => {
    await tap?.close();
    await app?.close();
    await stack?.stop();
  });

  const waitFor = (check: () => void | Promise<void>, timeout = 10_000) =>
    vi.waitFor(check, { timeout, interval: 25 });

  const outboxCount = () => prisma.outboxEvent.count();

  it('publishes created, authorized and captured with their sequence and correlation id', async () => {
    const created = await request(http)
      .post('/v1/payments')
      .set('authorization', bearer(key))
      .set('idempotency-key', randomUUID())
      .set('x-request-id', 'corr-create-1')
      .send(PAYMENT_BODY);
    expect(created.status).toBe(201);
    const id = (created.body as { id: string }).id;
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(200);

    await waitFor(() => expect(tap.forPayment(id)).toHaveLength(3));
    const messages = [...tap.forPayment(id)].sort(
      (a, b) => (a.body.sequence as number) - (b.body.sequence as number),
    );
    expect(
      messages.map((m) => [
        m.routingKey,
        m.body.sequence,
        m.body.previousStatus,
      ]),
    ).toEqual([
      ['payment.created', 1, null],
      ['payment.authorized', 2, 'pending'],
      ['payment.captured', 3, 'authorized'],
    ]);
    const first = messages[0]!;
    expect(first.properties).toMatchObject({
      messageId: first.body.id,
      type: 'payment.created',
      contentType: 'application/json',
      deliveryMode: 2,
      correlationId: 'corr-create-1',
    });
    expect(first.body).toMatchObject({
      version: 1,
      merchantId,
      paymentId: id,
      occurredAt: expect.any(String),
      data: { payment: { id, status: 'pending', amount: PAYMENT_BODY.amount } },
    });
    expect(messages[2]!.body).toMatchObject({
      data: { payment: { status: 'captured', capturedAt: expect.any(String) } },
    });
    // The relay marks rows after the broker's confirm, which can come a moment
    // after the copy reached the queue.
    await waitFor(async () => {
      const rows = await prisma.outboxEvent.findMany({
        where: { aggregateId: id },
      });
      expect(rows).toHaveLength(3);
      expect(
        rows.every((r) => r.publishedAt !== null && r.lockedUntil === null),
      ).toBe(true);
    });
  });

  it('records no event for a request that changes nothing (409 and 503)', async () => {
    const id = await createdPaymentId(http, key);
    await waitFor(async () =>
      expect(
        await prisma.outboxEvent.count({ where: { publishedAt: null } }),
      ).toBe(0),
    );
    const before = await outboxCount();
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(409);
    expect(
      (await confirmWith(http, key, id, 'pm_test_provider_unavailable')).status,
    ).toBe(503);
    expect(await outboxCount()).toBe(before);
  });

  it('records exactly one event for a change committed before a 409 (reconciliation)', async () => {
    const id = await createdPaymentId(http, key);
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    app.get(FakeProviderService).failNextCalls('capture', 1, 'timeout');
    expect((await paymentAction(http, key, id, 'capture')).status).toBe(503);
    expect((await paymentAction(http, key, id, 'cancel')).status).toBe(409);
    const rows = await prisma.outboxEvent.findMany({
      where: { aggregateId: id },
      orderBy: { sequence: 'asc' },
    });
    expect(rows.map((r) => [r.type, r.sequence])).toEqual([
      ['payment.created', 1],
      ['payment.authorized', 2],
      ['payment.captured', 3],
    ]);
    // Let the provider's late answer to the timed-out capture arrive.
    await new Promise((resolve) => setTimeout(resolve, 900));
  });

  it('SC-001: every history entry has exactly one event with the same type and sequence', async () => {
    const [{ missing, extra, history }] = await prisma.$queryRaw<
      { missing: bigint; extra: bigint; history: bigint }[]
    >`SELECT
        (SELECT count(*) FROM payment_events e
         WHERE (SELECT count(*) FROM outbox_events o
                WHERE o.aggregate_type = 'payment' AND o.aggregate_id = e.payment_id
                  AND o.sequence = e.sequence AND o.type = 'payment.' || e.type::text) <> 1
        ) AS missing,
        (SELECT count(*) FROM outbox_events o
         WHERE NOT EXISTS (SELECT 1 FROM payment_events e
                           WHERE e.payment_id = o.aggregate_id AND e.sequence = o.sequence)
        ) AS extra,
        (SELECT count(*) FROM payment_events) AS history`;
    expect(Number(history)).toBeGreaterThan(5);
    expect(Number(missing)).toBe(0);
    expect(Number(extra)).toBe(0);
  });

  it('SC-003: publishes within 2 s of the change at the 95th percentile', async () => {
    const changedAt = new Map<string, number>();
    for (let i = 0; i < 50; i += 1) {
      const id = await createdPaymentId(http, key);
      changedAt.set(id, Date.now());
    }
    await waitFor(() => {
      for (const id of changedAt.keys())
        expect(tap.forPayment(id)).toHaveLength(1);
    });
    const delays = [...changedAt]
      .map(([id, at]) => tap.forPayment(id)[0]!.receivedAt - at)
      .sort((a, b) => a - b);
    const p95 = delays[Math.ceil(delays.length * 0.95) - 1]!;
    expect(p95).toBeLessThan(2_000);
  });

  it('does not mark published an event no queue receives (NO_ROUTE)', async () => {
    const [{ id }] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO outbox_events (id, type, schema_version, aggregate_type, aggregate_id,
                                 merchant_id, sequence, payload, occurred_at)
      VALUES (uuidv7(), 'nobody.listens', 1, 'test', ${randomUUID()}::uuid,
              ${merchantId}::uuid, 1, '{}'::jsonb, now())
      RETURNING id`;
    await waitFor(async () => {
      const row = await prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
      expect(row.attempts).toBeGreaterThanOrEqual(1);
      expect(row.publishedAt).toBeNull();
      expect(row.lastError).toMatch(/NO_ROUTE/);
    });
    await prisma.outboxEvent.delete({ where: { id } });
  });

  it('SC-006: two relays publish 1,000 waiting events exactly once', async () => {
    // Stop the app's own relay: only the two instances below may publish.
    await app.get(OutboxRelay).beforeApplicationShutdown();
    const connection = app.get(RabbitMqConnection);
    const publishers: EventPublisher[] = [];
    const relay = () => {
      const publisher = new EventPublisher(connection);
      publishers.push(publisher);
      return new OutboxRelay(
        app.get(OutboxRepository),
        publisher,
        connection,
        app.get(AppConfigService),
      );
    };
    onTestFinished(() =>
      Promise.all(publishers.map((p) => p.onApplicationShutdown())).then(
        () => undefined,
      ),
    );
    const [a, b] = [relay(), relay()];
    const ids = new Set(
      (
        await prisma.$queryRaw<{ id: string }[]>`
          INSERT INTO outbox_events (id, type, schema_version, aggregate_type, aggregate_id,
                                     merchant_id, sequence, payload, occurred_at)
          SELECT uuidv7(), 'payment.created', 1, 'payment', g.aggregate_id, ${merchantId}::uuid,
                 1, jsonb_build_object('paymentId', g.aggregate_id), now()
          FROM (SELECT gen_random_uuid() AS aggregate_id FROM generate_series(1, 1000)) g
          RETURNING id`
      ).map((r) => r.id),
    );
    const drain = async (instance: OutboxRelay) => {
      for (;;) {
        const { claimed } = await instance.runOnce();
        if (claimed === 0) return;
      }
    };
    await Promise.all([drain(a), drain(b)]);

    await waitFor(() =>
      expect(
        tap.messages.filter((m) => ids.has(m.body.id as string)),
      ).toHaveLength(1_000),
    );
    // A moment more: no duplicate may arrive late.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const received = tap.messages.filter((m) => ids.has(m.body.id as string));
    expect(received).toHaveLength(1_000);
    expect(new Set(received.map((m) => m.body.id)).size).toBe(1_000);
    expect(
      await prisma.outboxEvent.count({
        where: { id: { in: [...ids] }, publishedAt: null },
      }),
    ).toBe(0);
  }, 60_000);
});
