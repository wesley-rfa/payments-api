import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Server } from 'node:http';
import { OutboxRelay } from '../src/infrastructure/outbox/outbox.relay.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { RabbitMqConnection } from '../src/infrastructure/rabbitmq/rabbitmq.connection.js';
import {
  createTestApp,
  TEST_OPERATOR_KEY,
  testEnv,
} from './support/create-test-app.js';
import { type EventTap, openEventTap } from './support/event-tap.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { onboardMerchant, uniqueEmail } from './support/merchants.js';
import { postPayment } from './support/payments.js';
import { type SpawnedApp, startReadyApp } from './support/spawn-app.js';

describe('Outbox during broker outages and crashes (e2e, feature 004)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let prisma: PrismaService;
  let tap: EventTap;
  let key: string;
  const spawned: SpawnedApp[] = [];

  beforeAll(async () => {
    stack = await startIsolatedStack('outage');
    app = await createTestApp(stack.env());
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    tap = await openEventTap(stack.rabbitmqUrl);
    ({ key } = await onboardMerchant(http));
    await vi.waitFor(
      () => expect(app.get(RabbitMqConnection).isConnected()).toBe(true),
      {
        timeout: 15_000,
      },
    );
  }, 180_000);
  afterAll(async () => {
    for (const child of spawned) child.child.kill('SIGKILL');
    await tap?.close();
    await app?.close();
    await stack?.unpauseBroker().catch(() => undefined);
    await stack?.stop();
  });

  const unpublished = (ids: string[]) =>
    prisma.outboxEvent.findMany({
      where: { aggregateId: { in: ids }, publishedAt: null },
    });

  it('SC-002: changes succeed while the broker is down; all events go out within 10 s after', async () => {
    // Drain anything from setup first, so the counts below are only ours.
    await vi.waitFor(
      async () =>
        expect(
          await prisma.outboxEvent.count({ where: { publishedAt: null } }),
        ).toBe(0),
      { timeout: 10_000 },
    );
    await stack.pauseBroker();
    const ids: string[] = [];
    try {
      for (let i = 0; i < 100; i += 1) {
        const res = await postPayment(http, key);
        expect(res.status).toBe(201);
        ids.push((res.body as { id: string }).id);
      }
      const waiting = await unpublished(ids);
      expect(waiting).toHaveLength(100);
      // The broker said nothing about them: no attempt is counted (review M1).
      expect(waiting.every((row) => row.attempts === 0)).toBe(true);
    } finally {
      await stack.unpauseBroker();
    }
    const resumedAt = Date.now();
    await vi.waitFor(
      async () => expect(await unpublished(ids)).toHaveLength(0),
      {
        timeout: 10_000,
        interval: 50,
      },
    );
    expect(Date.now() - resumedAt).toBeLessThan(10_000);
    await vi.waitFor(
      () => {
        for (const id of ids)
          expect(tap.forPayment(id).length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 5_000 },
    );
  }, 60_000);

  it('SC-004: events saved by a process killed before publishing are published after a restart', async () => {
    // Only the spawned processes below may publish.
    await app.get(OutboxRelay).beforeApplicationShutdown();
    const env = (relay: boolean) =>
      testEnv(
        stack.env({ OUTBOX_RELAY_ENABLED: String(relay), LOG_LEVEL: 'warn' }),
      );

    const first = await startReadyApp(env(false));
    spawned.push(first.app);
    const onboarding = await fetch(`${first.base}/v1/admin/merchants`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TEST_OPERATOR_KEY}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Crash', email: uniqueEmail('crash') }),
    });
    expect(onboarding.status).toBe(201);
    const merchantKey = (
      (await onboarding.json()) as { apiKey: { key: string } }
    ).apiKey.key;
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${first.base}/v1/payments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${merchantKey}`,
          'content-type': 'application/json',
          'idempotency-key': `crash-${i}-${Date.now()}`,
        },
        body: JSON.stringify({ amount: 500, currency: 'USD' }),
      });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }
    first.app.child.kill('SIGKILL');
    await first.app.exited;
    expect(await unpublished(ids)).toHaveLength(5);

    const second = await startReadyApp(env(true));
    spawned.push(second.app);
    await vi.waitFor(
      async () => expect(await unpublished(ids)).toHaveLength(0),
      {
        timeout: 10_000,
        interval: 50,
      },
    );
    await vi.waitFor(() => {
      for (const id of ids) expect(tap.forPayment(id)).toHaveLength(1);
    });
    second.app.child.kill('SIGTERM');
    await second.app.exited;
  }, 90_000);
});
