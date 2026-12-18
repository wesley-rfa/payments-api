import type { NestExpressApplication } from '@nestjs/platform-express';
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { generateApiKey } from '../src/modules/merchants/domain/api-key-secret.js';
import { PrismaApiKeyRepository } from '../src/modules/merchants/infrastructure/prisma-api-key.repository.js';
import { PrismaMerchantRepository } from '../src/modules/merchants/infrastructure/prisma-merchant.repository.js';
import { KEY_TRANSACTION_OPTIONS } from '../src/modules/merchants/infrastructure/prisma-api-key.repository.js';
import { AppException } from '../src/shared/errors/app.exception.js';
import { createTestApp } from './support/create-test-app.js';
import { uniqueEmail } from './support/merchants.js';

const newKey = () => {
  const { prefix, hash, hint } = generateApiKey();
  return { prefix, hash, hint };
};

describe('Merchant and API key repositories (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let merchants: PrismaMerchantRepository;
  let keys: PrismaApiKeyRepository;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    merchants = new PrismaMerchantRepository(prisma);
    keys = new PrismaApiKeyRepository(prisma);
  });
  afterAll(() => app.close());

  const createMerchant = (email = uniqueEmail()) =>
    merchants.createWithKey({ name: 'Repo Test', email }, newKey());

  it('creates a merchant with its first key, storing only hash and hint', async () => {
    const key = generateApiKey();
    const { merchant, apiKey } = await merchants.createWithKey(
      { name: 'Repo Test', email: uniqueEmail() },
      key,
    );
    const stored = await keys.findByPrefix(key.prefix);
    expect(stored).toMatchObject({
      id: apiKey.id,
      merchantId: merchant.id,
      hint: key.hint,
      revokedAt: null,
    });
    expect(stored!.hash.equals(key.hash)).toBe(true);
  });

  it('reports a duplicate email as MERCHANT_EMAIL_TAKEN', async () => {
    const email = uniqueEmail();
    await createMerchant(email);
    const error = await createMerchant(email).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('MERCHANT_EMAIL_TAKEN');
  });

  it('does not report a duplicate key prefix as a taken email', async () => {
    const key = newKey();
    await merchants.createWithKey({ name: 'A', email: uniqueEmail() }, key);
    const error = await merchants
      .createWithKey({ name: 'B', email: uniqueEmail() }, key)
      .catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(AppException);
  });

  it('lists one merchant keys newest first, page by page', async () => {
    const { merchant, apiKey: first } = await createMerchant();
    const second = await keys.withMerchantLock(merchant.id, (tx) =>
      tx.insertKey(newKey()),
    );
    const third = await keys.withMerchantLock(merchant.id, (tx) =>
      tx.insertKey(newKey()),
    );
    expect((await keys.list(merchant.id, null, 10)).map((k) => k.id)).toEqual([
      third.id,
      second.id,
      first.id,
    ]);
    expect(
      (await keys.list(merchant.id, third.id, 1)).map((k) => k.id),
    ).toEqual([second.id]);
  });

  it('scopes key lookups to the locked merchant', async () => {
    const a = await createMerchant();
    const b = await createMerchant();
    const found = await keys.withMerchantLock(a.merchant.id, (tx) =>
      tx.findKey(b.apiKey.id),
    );
    expect(found).toBeNull();
  });

  it('runs key changes of one merchant one at a time', async () => {
    const { merchant } = await createMerchant();
    const order: string[] = [];
    await Promise.all([
      keys.withMerchantLock(merchant.id, async () => {
        order.push('first:start');
        await sleep(300);
        order.push('first:end');
      }),
      sleep(50).then(() =>
        keys.withMerchantLock(merchant.id, async () => {
          order.push('second:start');
        }),
      ),
    ]);
    expect(order).toEqual(['first:start', 'first:end', 'second:start']);
  });

  it('revokes once and counts active keys', async () => {
    const { merchant, apiKey } = await createMerchant();
    const revoked = await keys.withMerchantLock(merchant.id, async (tx) => {
      await tx.insertKey(newKey());
      expect(await tx.countActiveKeys()).toBe(2);
      return tx.revokeKey(apiKey.id, new Date());
    });
    expect(revoked.revokedAt).toBeInstanceOf(Date);
    const again = await keys.withMerchantLock(merchant.id, (tx) =>
      tx.revokeKey(apiKey.id, new Date(Date.now() + 60_000)),
    );
    expect(again.revokedAt).toEqual(revoked.revokedAt);
  });

  it('records the last use at most once per minute', async () => {
    const key = newKey();
    await merchants.createWithKey({ name: 'T', email: uniqueEmail() }, key);
    await keys.touchLastUsed((await keys.findByPrefix(key.prefix))!.id);
    const first = (await keys.findByPrefix(key.prefix))!.lastUsedAt;
    expect(first).toBeInstanceOf(Date);
    await keys.touchLastUsed((await keys.findByPrefix(key.prefix))!.id);
    expect((await keys.findByPrefix(key.prefix))!.lastUsedAt).toEqual(first);
  });

  it('answers 503 instead of waiting forever for a stuck merchant lock', async () => {
    const { merchant } = await createMerchant();
    const original = KEY_TRANSACTION_OPTIONS.lockTimeoutMs;
    KEY_TRANSACTION_OPTIONS.lockTimeoutMs = 200;
    try {
      const holder = keys.withMerchantLock(merchant.id, () => sleep(1_000));
      await sleep(100);
      const error = await keys
        .withMerchantLock(merchant.id, async () => 'never')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).code).toBe('SERVICE_UNAVAILABLE');
      await holder;
    } finally {
      KEY_TRANSACTION_OPTIONS.lockTimeoutMs = original;
    }
  });
});
