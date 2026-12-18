import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import type { AppConfigService } from '../src/config/app-config.service.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { FakeProviderService } from '../src/modules/fake-provider/fake-provider.service.js';
import { PrismaFakeProviderStore } from '../src/modules/fake-provider/prisma-fake-provider.store.js';

describe('Fake provider memory (e2e, research R4)', () => {
  let store: PrismaFakeProviderStore;
  let provider: FakeProviderService;
  let prisma: PrismaClient;

  beforeAll(() => {
    const settings: Record<string, unknown> = {
      DATABASE_URL: inject('databaseUrl'),
      FAKE_PROVIDER_LATENCY_MS: 0,
      PROVIDER_TIMEOUT_MS: 200,
    };
    const config = {
      get: (key: string) => settings[key],
    } as unknown as AppConfigService;
    store = new PrismaFakeProviderStore(config);
    provider = new FakeProviderService(store, config);
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: inject('databaseUrl') }),
    });
  });
  afterAll(async () => {
    await store.onApplicationShutdown();
    await prisma.$disconnect();
  });

  const request = (payment: string, operation: string) => ({
    idempotencyKey: `${payment}:${operation}`,
    paymentReference: payment,
    amount: 1050,
    currency: 'BRL',
  });
  const rowsFor = (payment: string) =>
    prisma.fakeProviderOperation.findMany({
      where: { paymentReference: payment },
    });

  it('records a key once and answers the same outcome again', async () => {
    const payment = randomUUID();
    const first = await provider.authorize(
      request(payment, 'authorize'),
      'pm_test_success',
    );
    const again = await provider.authorize(
      request(payment, 'authorize'),
      'pm_test_declined',
    );
    expect(again).toEqual(first);
    expect(first).toMatchObject({
      outcome: 'succeeded',
      paymentMethod: 'pm_test_success',
    });
    expect(await rowsFor(payment)).toHaveLength(1);
  });

  it('records one row for concurrent calls with the same key', async () => {
    const payment = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 10 }, () =>
        provider.authorize(request(payment, 'authorize'), 'pm_test_success'),
      ),
    );
    expect(new Set(answers.map((a) => a.reference)).size).toBe(1);
    expect(await rowsFor(payment)).toHaveLength(1);
  });

  it('remembers a void without authorization and refuses a later authorization', async () => {
    const payment = randomUUID();
    await expect(
      provider.void(request(payment, 'void')),
    ).resolves.toMatchObject({
      released: false,
    });
    await expect(
      provider.authorize(request(payment, 'authorize'), 'pm_test_success'),
    ).rejects.toThrow(/already voided/);
    const rows = await rowsFor(payment);
    expect(rows.map((r) => [r.operation, r.outcome])).toEqual([
      ['void', 'succeeded'],
    ]);
  });

  it('captures a successful authorization once and stores amounts exactly', async () => {
    const payment = randomUUID();
    await provider.authorize(request(payment, 'authorize'), 'pm_test_success');
    await provider.capture(request(payment, 'capture'));
    await provider.capture(request(payment, 'capture'));
    const rows = await rowsFor(payment);
    expect(rows.map((r) => r.operation).sort()).toEqual([
      'authorize',
      'capture',
    ]);
    expect(rows.every((r) => r.amount === 1050n)).toBe(true);
  });
});
