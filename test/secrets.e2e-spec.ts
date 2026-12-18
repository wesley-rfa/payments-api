import { PrismaPg } from '@prisma/adapter-pg';
import { createHash, randomUUID } from 'node:crypto';
import { inject } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { TEST_OPERATOR_KEY, testEnv } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';
import { type SpawnedApp, startReadyApp } from './support/spawn-app.js';

/**
 * SC-003: a key's value is shown once and then never appears again: not in
 * stored data (other than its hash), not in later responses, not in the logs,
 * even at the most verbose log level. Runs the real process to read its output.
 */
describe('No secret leaks (e2e)', () => {
  let app: SpawnedApp;
  let base: string;
  let prisma: PrismaClient;

  beforeAll(async () => {
    ({ app, base } = await startReadyApp(testEnv({ LOG_LEVEL: 'trace' })));
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: inject('databaseUrl') }),
    });
  });
  afterAll(async () => {
    app.child.kill('SIGTERM');
    await app.exited;
    await prisma.$disconnect();
  });

  const call = async (
    method: string,
    path: string,
    key: string,
    idempotencyKey?: string,
  ) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      },
      body:
        method === 'POST' && path === '/v1/admin/merchants'
          ? JSON.stringify({ name: 'Leak Test', email: uniqueEmail('leak') })
          : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? JSON.parse(text) : null };
  };

  it('never shows or logs a key after the response that created it', async () => {
    // Every write carries an idempotency key, so its response is stored too.
    const onboarded = await call(
      'POST',
      '/v1/admin/merchants',
      TEST_OPERATOR_KEY,
      randomUUID(),
    );
    expect(onboarded.status).toBe(201);
    const first: string = onboarded.json.apiKey.key;
    const merchantId: string = onboarded.json.merchant.id;

    const createKey = randomUUID();
    const created = await call('POST', '/v1/api-keys', first, createKey);
    expect(created.status).toBe(201);
    const second: string = created.json.key;

    const rotated = await call(
      'POST',
      `/v1/api-keys/${onboarded.json.apiKey.id}/rotate`,
      second,
      randomUUID(),
    );
    expect(rotated.status).toBe(201);
    const third: string = rotated.json.key;

    const unknown = `sk_test_${'f'.repeat(12)}_${'Z'.repeat(43)}`;
    expect((await call('GET', '/v1/merchants/me', unknown)).status).toBe(401);
    expect((await call('GET', '/v1/merchants/me', first)).status).toBe(401);

    const later = [
      await call('GET', '/v1/merchants/me', second),
      await call('GET', '/v1/api-keys?limit=100', third),
      // A replay of the key creation: the stored copy has no secret.
      await call('POST', '/v1/api-keys', second, createKey),
    ];
    for (const res of later) expect([200, 201]).toContain(res.status);
    expect(later[2]?.json).toMatchObject({ id: created.json.id, key: null });

    const rows = await prisma.apiKey.findMany({ where: { merchantId } });
    const merchant = await prisma.merchant.findUniqueOrThrow({
      where: { id: merchantId },
    });
    const idempotencyRecords = await prisma.idempotencyRecord.findMany({
      where: { scope: { in: [`merchant:${merchantId}`, 'operator'] } },
    });
    expect(idempotencyRecords.length).toBeGreaterThanOrEqual(3);
    const storedWithoutHash = JSON.stringify([
      merchant,
      rows.map(({ hash: _hash, ...rest }) => rest),
      idempotencyRecords,
    ]);
    const output = app.stdout() + app.stderr();
    // Sanity: the log really is verbose and covers these requests.
    expect(output).toContain('/v1/api-keys');
    expect(output).toContain('[REDACTED]');

    const laterResponses = later.map((res) => res.text).join('\n');
    for (const key of [first, second, third, unknown]) {
      const secretPart = key.slice('sk_test_'.length + 13);
      const hash = createHash('sha256').update(key).digest();
      for (const leak of [
        key,
        secretPart,
        hash.toString('hex'),
        hash.toString('base64'),
        hash.toString('base64url'),
      ]) {
        expect(output).not.toContain(leak);
        expect(storedWithoutHash).not.toContain(leak);
        expect(laterResponses).not.toContain(leak);
      }
    }
    expect(output).not.toContain(TEST_OPERATOR_KEY);
    // Stored response bodies never reach the logs (FR-017).
    for (const record of idempotencyRecords) {
      if (record.responseBody)
        expect(output).not.toContain(record.responseBody);
    }
  });
});
