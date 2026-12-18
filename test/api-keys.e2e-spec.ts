import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { API_KEY_PATTERN } from '../src/modules/merchants/domain/api-key-secret.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';

interface KeyView {
  id: string;
  hint: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  key?: string;
}

describe('API keys (e2e, User Story 3)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  const api = (key: string) => ({
    list: (query = '') =>
      request(http)
        .get(`/v1/api-keys${query}`)
        .set('authorization', bearer(key)),
    create: () =>
      request(http).post('/v1/api-keys').set('authorization', bearer(key)),
    rotate: (id: string) =>
      request(http)
        .post(`/v1/api-keys/${id}/rotate`)
        .set('authorization', bearer(key)),
    revoke: (id: string) =>
      request(http)
        .delete(`/v1/api-keys/${id}`)
        .set('authorization', bearer(key)),
    me: () =>
      request(http).get('/v1/merchants/me').set('authorization', bearer(key)),
  });

  it('lists keys newest first, without secrets or hashes', async () => {
    const { key, apiKeyId } = await onboardMerchant(http);
    const created = (await api(key).create().expect(201)).body as KeyView;

    const res = await api(key).list().expect(200);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.data.map((k: KeyView) => k.id)).toEqual([
      created.id,
      apiKeyId,
    ]);
    for (const view of res.body.data as KeyView[]) {
      expect(Object.keys(view).sort()).toEqual(
        ['createdAt', 'hint', 'id', 'lastUsedAt', 'revokedAt'].sort(),
      );
    }
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(key);
    expect(text).not.toContain(created.key!);
  });

  it('pages with an opaque cursor', async () => {
    const { key } = await onboardMerchant(http);
    await api(key).create().expect(201);
    await api(key).create().expect(201);
    const all = (await api(key).list().expect(200)).body.data as KeyView[];
    expect(all).toHaveLength(3);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = `?limit=1${cursor ? `&cursor=${cursor}` : ''}`;
      const page = (await api(key).list(query).expect(200)).body as {
        data: KeyView[];
        nextCursor: string | null;
      };
      expect(page.data).toHaveLength(1);
      seen.push(page.data[0]!.id);
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.map((k) => k.id));
  });

  it.each([
    ['?cursor=not-a-cursor', 'query.cursor'],
    ['?limit=0', 'query.limit'],
    ['?limit=101', 'query.limit'],
  ])('rejects %s', async (query, path) => {
    const { key } = await onboardMerchant(http);
    const res = await api(key).list(query).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors[0].path).toBe(path);
  });

  it('creates a key that works at once and is shown only in the response', async () => {
    const { key } = await onboardMerchant(http);
    const res = await api(key).create().expect(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.key).toMatch(API_KEY_PATTERN);
    await api(res.body.key).me().expect(200);
  });

  it('rotates: the old key stops working and the new one works', async () => {
    const { key, apiKeyId } = await onboardMerchant(http);
    const res = await api(key).rotate(apiKeyId).expect(201);
    expect(res.body.key).toMatch(API_KEY_PATTERN);
    expect(res.body.id).not.toBe(apiKeyId);

    await api(key).me().expect(401);
    await api(res.body.key).me().expect(200);
  });

  it('refuses to rotate a revoked key', async () => {
    const { key, apiKeyId } = await onboardMerchant(http);
    const second = (await api(key).create().expect(201)).body as KeyView;
    await api(second.key!).revoke(apiKeyId).expect(204);

    const res = await api(second.key!).rotate(apiKeyId).expect(409);
    expect(res.body.code).toBe('API_KEY_REVOKED');
  });

  it('revokes a key at once, and revoking again changes nothing', async () => {
    const { key, apiKeyId } = await onboardMerchant(http);
    const second = (await api(key).create().expect(201)).body as KeyView;

    await api(second.key!).revoke(apiKeyId).expect(204);
    await api(key).me().expect(401);
    const revokedAt = (
      await prisma.apiKey.findUniqueOrThrow({ where: { id: apiKeyId } })
    ).revokedAt;

    await api(second.key!).revoke(apiKeyId).expect(204);
    expect(
      (await prisma.apiKey.findUniqueOrThrow({ where: { id: apiKeyId } }))
        .revokedAt,
    ).toEqual(revokedAt);
  });

  it('refuses to revoke the last active key', async () => {
    const { key, apiKeyId } = await onboardMerchant(http);
    const res = await api(key).revoke(apiKeyId).expect(409);
    expect(res.body.code).toBe('LAST_ACTIVE_KEY');
    await api(key).me().expect(200);
  });

  it('rotates a key exactly once under 20 concurrent requests', async () => {
    const { key, apiKeyId, merchant } = await onboardMerchant(http);
    // Authenticate with a second key, so late requests are not 401s.
    const otherKey = (await api(key).create().expect(201)).body.key;

    const results = await Promise.all(
      Array.from({ length: 20 }, () => api(otherKey).rotate(apiKeyId)),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(19);
    for (const res of results.filter((r) => r.status === 409)) {
      expect(res.body.code).toBe('API_KEY_REVOKED');
    }
    expect(
      await prisma.apiKey.count({ where: { merchantId: merchant.id } }),
    ).toBe(3);
  });

  it('keeps one active key when the last two are revoked at once', async () => {
    const { key, apiKeyId, merchant } = await onboardMerchant(http);
    const second = (await api(key).create().expect(201)).body as KeyView;

    const results = await Promise.all([
      api(key).revoke(second.id),
      api(second.key!).revoke(apiKeyId),
    ]);
    const statuses = results.map((r) => r.status);
    expect(statuses).toContain(204);
    // The other request either lost the race (409) or its own key was the
    // one revoked first (401). It never succeeds too.
    expect(statuses.filter((s) => s === 204)).toHaveLength(1);
    for (const status of statuses.filter((s) => s !== 204)) {
      expect([401, 409]).toContain(status);
    }
    expect(
      await prisma.apiKey.count({
        where: { merchantId: merchant.id, revokedAt: null },
      }),
    ).toBe(1);
  });
});
