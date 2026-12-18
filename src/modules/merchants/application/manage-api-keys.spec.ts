import { randomUUID } from 'node:crypto';
import { AppException } from '../../../shared/errors/app.exception.js';
import { encodeCursor } from '../../../shared/pagination/cursor.js';
import { parseApiKey } from '../domain/api-key-secret.js';
import type { ApiKey, NewApiKey, StoredApiKey } from '../domain/api-key.js';
import {
  ApiKeyRepository,
  type MerchantKeysTransaction,
} from '../domain/ports.js';
import { ManageApiKeys } from './manage-api-keys.js';

/** In-memory repository; the lock is a per-merchant promise chain. */
class InMemoryApiKeys extends ApiKeyRepository {
  readonly rows: StoredApiKey[] = [];
  private readonly locks = new Map<string, Promise<unknown>>();
  private sequence = 0;

  add(merchantId: string, key: NewApiKey, revokedAt: Date | null = null) {
    this.sequence += 1;
    const row: StoredApiKey = {
      // Increasing ids, like UUID v7.
      id: `00000000-0000-7000-8000-${String(this.sequence).padStart(12, '0')}`,
      merchantId,
      ...key,
      createdAt: new Date(),
      lastUsedAt: null,
      revokedAt,
    };
    this.rows.push(row);
    return row;
  }

  async findByPrefix(prefix: string) {
    return this.rows.find((r) => r.prefix === prefix) ?? null;
  }

  async list(merchantId: string, beforeId: string | null, limit: number) {
    return this.rows
      .filter(
        (r) => r.merchantId === merchantId && (!beforeId || r.id < beforeId),
      )
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }

  async touchLastUsed() {}

  withMerchantLock<T>(
    merchantId: string,
    work: (tx: MerchantKeysTransaction) => Promise<T>,
  ): Promise<T> {
    const tx: MerchantKeysTransaction = {
      findKey: async (id) =>
        this.rows.find((r) => r.id === id && r.merchantId === merchantId) ??
        null,
      countActiveKeys: async () =>
        this.rows.filter((r) => r.merchantId === merchantId && !r.revokedAt)
          .length,
      insertKey: async (key) => this.add(merchantId, key),
      revokeKey: async (id, at) => {
        const row = this.rows.find((r) => r.id === id)!;
        row.revokedAt ??= at;
        return row;
      },
    };
    const previous = this.locks.get(merchantId) ?? Promise.resolve();
    const next = previous.then(() => work(tx));
    this.locks.set(
      merchantId,
      next.catch(() => {}),
    );
    return next;
  }
}

const newKey = (): NewApiKey => ({
  prefix: randomUUID().slice(0, 12).replace('-', '0'),
  hash: Buffer.alloc(32),
  hint: 'hint',
});

const codeOf = async (promise: Promise<unknown>) => {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AppException);
  return (error as AppException).code;
};

describe('ManageApiKeys', () => {
  let repo: InMemoryApiKeys;
  let manage: ManageApiKeys;
  const M = 'merchant-a';

  beforeEach(() => {
    repo = new InMemoryApiKeys();
    manage = new ManageApiKeys(repo);
  });

  describe('list', () => {
    it('pages newest first with an opaque cursor', async () => {
      const [k1, k2, k3] = [newKey(), newKey(), newKey()].map((k) =>
        repo.add(M, k),
      );
      repo.add('merchant-b', newKey());

      const first = await manage.list(M, null, 2);
      expect(first.data.map((k: ApiKey) => k.id)).toEqual([k3!.id, k2!.id]);
      expect(first.nextCursor).toBe(encodeCursor(k2!.id));

      const second = await manage.list(M, k2!.id, 2);
      expect(second).toEqual({ data: [k1], nextCursor: null });
    });
  });

  describe('create', () => {
    it('returns a new working key once and stores only its hash', async () => {
      const { apiKey, keyValue } = await manage.create(M);
      const parsed = parseApiKey(keyValue)!;
      const stored = await repo.findByPrefix(parsed.prefix);
      expect(stored?.id).toBe(apiKey.id);
      expect(stored?.hash.equals(parsed.hash)).toBe(true);
      expect(JSON.stringify(stored)).not.toContain(keyValue);
    });
  });

  describe('rotate', () => {
    it('revokes the old key and returns its replacement', async () => {
      const old = repo.add(M, newKey());
      const { apiKey } = await manage.rotate(M, old.id);
      expect(old.revokedAt).toBeInstanceOf(Date);
      expect(apiKey.revokedAt).toBeNull();
      expect(apiKey.id).not.toBe(old.id);
    });

    it('refuses a revoked key', async () => {
      const old = repo.add(M, newKey(), new Date());
      expect(await codeOf(manage.rotate(M, old.id))).toBe('API_KEY_REVOKED');
      expect(repo.rows).toHaveLength(1);
    });

    it("answers not found for another merchant's key", async () => {
      const foreign = repo.add('merchant-b', newKey());
      expect(await codeOf(manage.rotate(M, foreign.id))).toBe(
        'RESOURCE_NOT_FOUND',
      );
      expect(foreign.revokedAt).toBeNull();
    });

    it('rotates a key only once under concurrent requests', async () => {
      const old = repo.add(M, newKey());
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, () => manage.rotate(M, old.id)),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(repo.rows).toHaveLength(2);
    });
  });

  describe('revoke', () => {
    it('revokes a key when another one stays active', async () => {
      const a = repo.add(M, newKey());
      repo.add(M, newKey());
      await manage.revoke(M, a.id);
      expect(a.revokedAt).toBeInstanceOf(Date);
    });

    it('is idempotent', async () => {
      const at = new Date('2026-01-01T00:00:00Z');
      const a = repo.add(M, newKey(), at);
      repo.add(M, newKey());
      await manage.revoke(M, a.id);
      expect(a.revokedAt).toBe(at);
    });

    it('refuses the last active key', async () => {
      const only = repo.add(M, newKey());
      repo.add(M, newKey(), new Date());
      expect(await codeOf(manage.revoke(M, only.id))).toBe('LAST_ACTIVE_KEY');
      expect(only.revokedAt).toBeNull();
    });

    it('keeps one active key when the last two are revoked at once', async () => {
      const a = repo.add(M, newKey());
      const b = repo.add(M, newKey());
      await Promise.allSettled([
        manage.revoke(M, a.id),
        manage.revoke(M, b.id),
      ]);
      expect([a, b].filter((k) => k.revokedAt === null)).toHaveLength(1);
    });

    it("answers not found for another merchant's key", async () => {
      const foreign = repo.add('merchant-b', newKey());
      repo.add('merchant-b', newKey());
      expect(await codeOf(manage.revoke(M, foreign.id))).toBe(
        'RESOURCE_NOT_FOUND',
      );
    });
  });
});
