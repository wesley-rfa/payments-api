import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { SecretBox } from '../src/modules/webhooks/infrastructure/secret-box.js';
import { createTestApp, testEnv } from './support/create-test-app.js';
import { createDatabase, deployMigrations } from './support/databases.js';
import {
  startIsolatedStack,
  type IsolatedStack,
} from './support/isolated-stack.js';
import { bearer, onboardMerchant, uniqueEmail } from './support/merchants.js';
import { postPayment } from './support/payments.js';
import { startReadyApp } from './support/spawn-app.js';
import {
  startWebhookReceiver,
  type WebhookReceiver,
} from './support/webhook-receiver.js';

const MAX_ATTEMPTS = 4;
const BASE_MS = 200;
const TIMEOUT_MS = 300;

describe('Webhook retries (e2e, feature 005 US2)', () => {
  let stack: IsolatedStack;
  let app: NestExpressApplication;
  let http: Server;
  let prisma: PrismaService;
  let box: SecretBox;
  let receiver: WebhookReceiver;

  beforeAll(async () => {
    [stack, receiver] = await Promise.all([
      startIsolatedStack('webhook_retries'),
      startWebhookReceiver(),
    ]);
    app = await createTestApp(
      stack.env({
        WEBHOOK_WORKER_ENABLED: 'true',
        WEBHOOK_ALLOW_HTTP: 'true',
        WEBHOOK_ALLOWED_PRIVATE_HOSTS: '127.0.0.1',
        WEBHOOK_POLL_INTERVAL_MS: '20',
        WEBHOOK_TIMEOUT_MS: String(TIMEOUT_MS),
        WEBHOOK_MAX_ATTEMPTS: String(MAX_ATTEMPTS),
        WEBHOOK_RETRY_BASE_MS: String(BASE_MS),
        WEBHOOK_RETRY_MAX_MS: String(BASE_MS * 4),
        FAKE_PROVIDER_LATENCY_MS: '10',
      }),
    );
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    box = app.get(SecretBox);
  }, 180_000);
  afterAll(async () => {
    await app?.close();
    await receiver?.close();
    await stack?.stop();
  });

  const waitFor = (check: () => void | Promise<void>, timeout = 15_000) =>
    vi.waitFor(check, { timeout, interval: 25 });
  const settle = (ms = 1_000) =>
    new Promise((resolve) => setTimeout(resolve, ms));

  async function register(key: string, path: string) {
    return (
      await request(http)
        .post('/v1/webhook-endpoints')
        .set('authorization', bearer(key))
        .send({ url: receiver.url(path) })
        .expect(201)
    ).body as { id: string };
  }
  const deliveryOf = (endpointId: string) =>
    prisma.webhookDelivery.findFirstOrThrow({ where: { endpointId } });

  it('succeeds on the third attempt with the same event and body, waiting at least the backoff of each attempt', async () => {
    const { key } = await onboardMerchant(http);
    const endpoint = await register(key, '/flaky');
    receiver.respond('/flaky', (_req, res, nth) =>
      res.writeHead(nth <= 2 ? 500 : 200).end(),
    );
    await postPayment(http, key).expect(201);

    await waitFor(async () =>
      expect((await deliveryOf(endpoint.id)).status).toBe('delivered'),
    );
    const hits = receiver.received('/flaky');
    expect(hits).toHaveLength(3);
    expect(new Set(hits.map((h) => h.headers['payments-event-id'])).size).toBe(
      1,
    );
    expect(new Set(hits.map((h) => h.rawBody)).size).toBe(1);
    // Waits are base × 2^(n-1) with equal jitter: at least 100 ms, then 200 ms.
    expect(hits[1]!.at - hits[0]!.at).toBeGreaterThanOrEqual(BASE_MS / 2 - 5);
    expect(hits[2]!.at - hits[1]!.at).toBeGreaterThanOrEqual(BASE_MS - 5);
    expect(await deliveryOf(endpoint.id)).toMatchObject({
      attempts: 3,
      lastStatusCode: 200,
    });
  });

  it('is dead after exactly the maximum attempts, with the last status, and is not tried again', async () => {
    const { key } = await onboardMerchant(http);
    const endpoint = await register(key, '/down');
    receiver.respond('/down', (_req, res) => res.writeHead(503).end());
    await postPayment(http, key).expect(201);

    await waitFor(async () =>
      expect((await deliveryOf(endpoint.id)).status).toBe('dead'),
    );
    expect(await deliveryOf(endpoint.id)).toMatchObject({
      attempts: MAX_ATTEMPTS,
      lastStatusCode: 503,
      deliveredAt: null,
    });
    await settle();
    expect(receiver.received('/down')).toHaveLength(MAX_ATTEMPTS);
  });

  it('cuts every attempt at the time limit and counts it as failed', async () => {
    const { key } = await onboardMerchant(http);
    const endpoint = await register(key, '/hangs');
    receiver.respond('/hangs', () => undefined);
    await postPayment(http, key).expect(201);
    await waitFor(async () =>
      expect((await deliveryOf(endpoint.id)).status).toBe('dead'),
    );
    expect(await deliveryOf(endpoint.id)).toMatchObject({
      attempts: MAX_ATTEMPTS,
      lastStatusCode: null,
      lastError: `timeout after ${TIMEOUT_MS} ms`,
    });
  });

  it('does not follow a redirect', async () => {
    const { key } = await onboardMerchant(http);
    const endpoint = await register(key, '/moved');
    receiver.respond('/moved', (_req, res) =>
      res.writeHead(302, { location: receiver.url('/target') }).end(),
    );
    await postPayment(http, key).expect(201);
    await waitFor(async () =>
      expect((await deliveryOf(endpoint.id)).status).toBe('dead'),
    );
    expect(await deliveryOf(endpoint.id)).toMatchObject({
      lastStatusCode: 302,
      lastError: 'redirect not followed',
    });
    expect(receiver.received('/target')).toEqual([]);
  });

  it('keeps delivering to healthy endpoints while one endpoint hangs on a steady flow (SC-005)', async () => {
    const slow = await onboardMerchant(http);
    const other = await onboardMerchant(http);
    await register(slow.key, '/stuck');
    await register(slow.key, '/healthy-same');
    await register(other.key, '/healthy-other');
    let active = 0;
    let maxActive = 0;
    receiver.respond('/stuck', (_req, res) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      res.on('close', () => (active -= 1));
    });

    for (let i = 0; i < 12; i += 1)
      await postPayment(http, slow.key).expect(201);
    const lastChange = Date.now();
    await postPayment(http, other.key).expect(201);

    await waitFor(
      () => expect(receiver.received('/healthy-same')).toHaveLength(12),
      5_000,
    );
    await waitFor(
      () => expect(receiver.received('/healthy-other')).toHaveLength(1),
      5_000,
    );
    expect(
      Math.max(...receiver.received('/healthy-same').map((h) => h.at)) -
        lastChange,
    ).toBeLessThan(5_000);
    // The hanging endpoint never holds more than its share of the worker.
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  it('never calls a private address when it is not allowed, by name or by IP literal (SC-007)', async () => {
    const merchant = await prisma.merchant.create({
      data: { name: 'Blocked', email: uniqueEmail('blocked') },
    });
    const port = new URL(receiver.url('/')).port;
    const cases = [
      { path: '/blocked-name', url: `http://localhost:${port}/blocked-name` },
      {
        path: '/blocked-ip',
        url: `http://[::ffff:127.0.0.1]:${port}/blocked-ip`,
      },
    ];
    const ids: string[] = [];
    for (const { url } of cases) {
      // Written straight to the database, as if the rules changed after registration.
      const id = randomUUID();
      await prisma.webhookEndpoint.create({
        data: {
          id,
          merchantId: merchant.id,
          url,
          eventTypes: ['*'],
          status: 'enabled',
          secretCiphertext: box.encrypt('whsec_blocked', id),
        },
      });
      await prisma.webhookDelivery.create({
        data: {
          endpointId: id,
          merchantId: merchant.id,
          eventId: randomUUID(),
          eventType: 'payment.created',
          body: '{}',
          status: 'pending',
        },
      });
      ids.push(id);
    }
    for (const id of ids) {
      await waitFor(async () =>
        expect((await deliveryOf(id)).status).toBe('dead'),
      );
      expect((await deliveryOf(id)).lastError).toBe(
        'url not allowed: private or reserved address',
      );
    }
    for (const { path } of cases) expect(receiver.received(path)).toEqual([]);
  });

  it('delivers after a restart a delivery that was being attempted when the service was killed (SC-008)', async () => {
    const databaseUrl = await createDatabase('webhook_restart');
    await deployMigrations(databaseUrl);
    const db = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl }),
    });
    const env = testEnv({
      DATABASE_URL: databaseUrl,
      RABBITMQ_URL: stack.rabbitmqUrl,
      // Only the worker: the delivery is written below, no event is needed.
      EVENT_CONSUMERS_ENABLED: 'false',
      OUTBOX_RELAY_ENABLED: 'false',
      WEBHOOK_WORKER_ENABLED: 'true',
      WEBHOOK_ALLOW_HTTP: 'true',
      WEBHOOK_ALLOWED_PRIVATE_HOSTS: '127.0.0.1',
      WEBHOOK_POLL_INTERVAL_MS: '50',
      WEBHOOK_TIMEOUT_MS: '1000',
    });
    try {
      const merchant = await db.merchant.create({
        data: { name: 'Restart', email: uniqueEmail('restart') },
      });
      const endpointId = randomUUID();
      await db.webhookEndpoint.create({
        data: {
          id: endpointId,
          merchantId: merchant.id,
          url: receiver.url('/restart'),
          eventTypes: ['*'],
          status: 'enabled',
          secretCiphertext: box.encrypt('whsec_restart', endpointId),
        },
      });
      const delivery = await db.webhookDelivery.create({
        data: {
          endpointId,
          merchantId: merchant.id,
          eventId: randomUUID(),
          eventType: 'payment.created',
          body: '{"id":"restart"}',
          status: 'pending',
        },
      });
      // First attempt hangs; the process is killed in the middle of it.
      receiver.respond('/restart', (_req, res, nth) =>
        nth === 1 ? undefined : res.writeHead(204).end(),
      );

      const first = await startReadyApp(env);
      await waitFor(() =>
        expect(receiver.received('/restart')).toHaveLength(1),
      );
      first.app.child.kill('SIGKILL');
      await first.app.exited;

      const second = await startReadyApp(env);
      try {
        // The killed attempt's lease (time limit + 15 s) expires, then it is made again.
        await waitFor(
          async () =>
            expect(
              (
                await db.webhookDelivery.findUniqueOrThrow({
                  where: { id: delivery.id },
                })
              ).status,
            ).toBe('delivered'),
          40_000,
        );
      } finally {
        second.app.child.kill('SIGTERM');
        await second.app.exited;
      }
      const hits = receiver.received('/restart');
      expect(hits).toHaveLength(2);
      expect(hits[1]!.headers['payments-delivery-id']).toBe(delivery.id);
      expect(hits[1]!.rawBody).toBe('{"id":"restart"}');
    } finally {
      await db.$disconnect();
    }
  }, 120_000);
});
