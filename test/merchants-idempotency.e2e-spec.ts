import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { TEST_OPERATOR_KEY, createTestApp } from './support/create-test-app.js';
import {
  bearer,
  type OnboardedMerchant,
  onboardMerchant,
  uniqueEmail,
} from './support/merchants.js';

describe('Idempotency on merchant and key endpoints (e2e, User Story 4)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let m: OnboardedMerchant;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    m = await onboardMerchant(http);
  });
  afterAll(() => app.close());

  const keysOf = (merchantId: string) =>
    prisma.apiKey.count({ where: { merchantId } });
  const as = (key: string, idempotencyKey?: string) => {
    const withHeaders = (req: request.Test) => {
      req.set('authorization', bearer(key));
      if (idempotencyKey !== undefined)
        req.set('idempotency-key', idempotencyKey);
      return req;
    };
    return {
      create: () => withHeaders(request(http).post('/v1/api-keys')),
      rotate: (id: string) =>
        withHeaders(request(http).post(`/v1/api-keys/${id}/rotate`)),
      revoke: (id: string) =>
        withHeaders(request(http).delete(`/v1/api-keys/${id}`)),
    };
  };

  it('replays a rotation with the secret withheld and rotates only once', async () => {
    // A second key authenticates the calls, so rotating the first one is safe.
    const second = (await as(m.key).create()).body as { key: string };
    const k = randomUUID();

    const first = await as(second.key, k).rotate(m.apiKeyId);
    const replay = await as(second.key, k).rotate(m.apiKeyId);

    expect(first.status).toBe(201);
    expect(first.body.key).toEqual(expect.stringMatching(/^sk_test_/));
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.headers['cache-control']).toBe('no-store');
    expect(replay.body).toEqual({ ...first.body, key: null });
    // Original, second key and exactly one replacement.
    expect(await keysOf(m.merchant.id)).toBe(3);
  });

  it('creates one key for two requests with the same idempotency key', async () => {
    const k = randomUUID();
    const first = await as(m.key, k).create();
    const replay = await as(m.key, k).create();

    expect(first.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body).toEqual({ ...first.body, key: null });
    expect(await keysOf(m.merchant.id)).toBe(2);
  });

  it('replays a revocation as 204', async () => {
    const extra = (await as(m.key).create()).body as { id: string };
    const k = randomUUID();
    const first = await as(m.key, k).revoke(extra.id);
    const replay = await as(m.key, k).revoke(extra.id);

    expect(first.status).toBe(204);
    expect(replay.status).toBe(204);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.text).toBe('');
  });

  it('onboards one merchant for two operator requests with the same key', async () => {
    const k = randomUUID();
    const email = uniqueEmail('idem');
    const onboard = () =>
      request(http)
        .post('/v1/admin/merchants')
        .set('authorization', bearer(TEST_OPERATOR_KEY))
        .set('idempotency-key', k)
        .send({ name: 'Idempotent Inc', email });

    const first = await onboard();
    const replay = await onboard();

    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.merchant).toEqual(first.body.merchant);
    expect(replay.body.apiKey).toEqual({ ...first.body.apiKey, key: null });
    expect(await prisma.merchant.count({ where: { email } })).toBe(1);
  });

  it("keeps the operator's keys apart from a merchant's", async () => {
    const k = randomUUID();
    const operator = await request(http)
      .post('/v1/admin/merchants')
      .set('authorization', bearer(TEST_OPERATOR_KEY))
      .set('idempotency-key', k)
      .send({ name: 'Scoped', email: uniqueEmail('scoped') });
    const merchant = await as(m.key, k).create();

    expect(operator.status).toBe(201);
    expect(merchant.status).toBe(201);
    expect(merchant.headers['idempotent-replayed']).toBeUndefined();
  });

  it.each([
    ['empty', ''],
    ['256 characters', 'x'.repeat(256)],
  ])('rejects an %s idempotency key', async (_name, value) => {
    const res = await as(m.key, value).create();
    expect(res.status).toBe(400);
    expect(res.body.errors[0].path).toBe('headers.idempotency-key');
    expect(await keysOf(m.merchant.id)).toBe(1);
  });

  it('behaves as before without the header', async () => {
    await as(m.key).create().expect(201);
    await as(m.key).create().expect(201);
    expect(await keysOf(m.merchant.id)).toBe(3);
  });
});
