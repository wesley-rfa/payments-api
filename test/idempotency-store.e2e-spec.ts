import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { PrismaIdempotencyStore } from '../src/shared/idempotency/prisma-idempotency.store.js';
import { createTestApp } from './support/create-test-app.js';

const FP = 'a'.repeat(64);
const OTHER_FP = 'b'.repeat(64);

describe('Idempotency store (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let store: PrismaIdempotencyStore;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    store = new PrismaIdempotencyStore(prisma);
  });
  afterAll(() => app.close());

  const scope = () => `merchant:${randomUUID()}`;
  const age = (s: string, key: string, column: 'expires_at' | 'locked_at') =>
    prisma.$executeRawUnsafe(
      `UPDATE idempotency_keys SET ${column} = now() - interval '61 seconds'
       WHERE scope = $1 AND key = $2`,
      s,
      key,
    );

  it('gives a new key to exactly one of 20 concurrent claims', async () => {
    const s = scope();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => store.claim(s, 'k', FP)),
    );
    expect(results.filter((r) => r.owned)).toHaveLength(1);
  });

  it('shows the record to non-owners, in progress and then completed', async () => {
    const s = scope();
    const claim = await store.claim(s, 'k', FP);
    if (!claim.owned) throw new Error('expected to own the key');

    expect(await store.claim(s, 'k', FP)).toEqual({ owned: false });
    expect(await store.find(s, 'k')).toMatchObject({
      id: claim.id,
      fingerprint: FP,
      state: 'in_progress',
      responseStatus: null,
    });

    expect(
      await store.complete(claim.id, claim.token, 201, '{"b":1,"a":2}'),
    ).toBe(true);
    expect(await store.claim(s, 'k', OTHER_FP)).toEqual({ owned: false });
    expect(await store.find(s, 'k')).toMatchObject({
      state: 'completed',
      fingerprint: FP,
      responseStatus: 201,
      responseBody: '{"b":1,"a":2}',
    });
  });

  it('keys of different scopes do not collide', async () => {
    expect((await store.claim(scope(), 'shared', FP)).owned).toBe(true);
    expect((await store.claim(scope(), 'shared', FP)).owned).toBe(true);
  });

  it.each(['expires_at', 'locked_at'] as const)(
    'takes over a record whose %s is past, and starts it over',
    async (column) => {
      const s = scope();
      const first = await store.claim(s, 'k', FP);
      if (!first.owned) throw new Error('expected to own the key');
      if (column === 'expires_at') {
        await store.complete(first.id, first.token, 201, '{}');
      }
      await age(s, 'k', column);

      const second = await store.claim(s, 'k', OTHER_FP);
      expect(second.owned).toBe(true);
      if (!second.owned) return;
      expect(second.token).not.toBe(first.token);
      const row = await prisma.idempotencyRecord.findUniqueOrThrow({
        where: { scope_key: { scope: s, key: 'k' } },
      });
      expect(row).toMatchObject({
        fingerprint: OTHER_FP,
        state: 'in_progress',
        responseStatus: null,
        responseBody: null,
      });
      expect(row.expiresAt.getTime()).toBeGreaterThan(
        Date.now() + 23 * 3600_000,
      );

      // The old owner can neither complete nor release the new record.
      expect(await store.complete(first.id, first.token, 201, '{}')).toBe(
        false,
      );
      await store.release(first.id, first.token);
      expect(await store.find(s, 'k')).toMatchObject({ state: 'in_progress' });

      // After completion the next claim replays: it is not taken over again.
      expect(
        await store.complete(second.id, second.token, 201, '{"n":2}'),
      ).toBe(true);
      expect(await store.claim(s, 'k', OTHER_FP)).toEqual({ owned: false });
    },
  );

  it('does not take over a fresh in-progress record', async () => {
    const s = scope();
    await store.claim(s, 'k', FP);
    expect(await store.claim(s, 'k', FP)).toEqual({ owned: false });
  });

  it('releases the record for its owner only', async () => {
    const s = scope();
    const claim = await store.claim(s, 'k', FP);
    if (!claim.owned) throw new Error('expected to own the key');
    await store.release(claim.id, randomUUID());
    expect(await store.find(s, 'k')).not.toBeNull();
    await store.release(claim.id, claim.token);
    expect(await store.find(s, 'k')).toBeNull();
    expect((await store.claim(s, 'k', FP)).owned).toBe(true);
  });

  it('purges only expired records', async () => {
    const s = scope();
    for (const key of ['old-1', 'old-2', 'live']) await store.claim(s, key, FP);
    await age(s, 'old-1', 'expires_at');
    await age(s, 'old-2', 'expires_at');

    let deleted = 0;
    let batch: number;
    do {
      batch = await store.purgeExpired(1);
      deleted += batch;
    } while (batch > 0);

    expect(deleted).toBeGreaterThanOrEqual(2);
    expect(await store.find(s, 'old-1')).toBeNull();
    expect(await store.find(s, 'old-2')).toBeNull();
    expect(await store.find(s, 'live')).not.toBeNull();
  });

  it('does not purge a record that is being taken over', async () => {
    const s = scope();
    await store.claim(s, 'k', FP);
    await age(s, 'k', 'expires_at');

    await prisma.$transaction(async (tx) => {
      // Holds the row like a takeover in flight, and renews its expiry.
      await tx.$queryRaw`SELECT id FROM idempotency_keys
        WHERE scope = ${s} AND key = 'k' FOR UPDATE`;
      await tx.$executeRaw`UPDATE idempotency_keys
        SET expires_at = now() + interval '1 day' WHERE scope = ${s} AND key = 'k'`;
      // A purge on another connection skips the locked row instead of waiting.
      await store.purgeExpired(1000);
    });

    expect(await store.find(s, 'k')).not.toBeNull();
  });
});
