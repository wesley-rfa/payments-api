import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { API_KEY_PATTERN } from '../src/modules/merchants/domain/api-key-secret.js';
import { TEST_OPERATOR_KEY, createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant, uniqueEmail } from './support/merchants.js';

describe('Merchants (e2e)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
  });
  afterAll(() => app.close());

  const onboard = (body: unknown, key = TEST_OPERATOR_KEY) =>
    request(http)
      .post('/v1/admin/merchants')
      .set('authorization', bearer(key))
      .send(body as object);

  describe('POST /v1/admin/merchants (User Story 1)', () => {
    it('creates the merchant and returns its first key once', async () => {
      const email = uniqueEmail('acme');
      const res = await onboard({
        name: '  Acme  ',
        email: email.toUpperCase(),
      });

      expect(res.status).toBe(201);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.body.merchant).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        name: 'Acme',
        email,
        createdAt: expect.any(String),
      });
      const { apiKey } = res.body;
      expect(apiKey.key).toMatch(API_KEY_PATTERN);
      expect(apiKey).toEqual({
        id: expect.any(String),
        key: apiKey.key,
        hint: `${apiKey.key.slice(0, 20)}…${apiKey.key.slice(-4)}`,
        createdAt: expect.any(String),
        lastUsedAt: null,
        revokedAt: null,
      });

      const me = await request(http)
        .get('/v1/merchants/me')
        .set('authorization', bearer(apiKey.key));
      // The profile endpoint arrives with User Story 2; the key is accepted.
      expect(me.status).not.toBe(401);
    });

    it('stores only the hash and hint of the key', async () => {
      const { key, apiKeyId } = await onboardMerchant(http);
      const row = await prisma.apiKey.findUniqueOrThrow({
        where: { id: apiKeyId },
      });
      const stored = JSON.stringify({ ...row, hash: undefined });
      expect(stored).not.toContain(key);
      expect(stored).not.toContain(key.slice(21));
      expect(Buffer.from(row.hash)).toHaveLength(32);
    });

    it('rejects an email already in use, in any letter case', async () => {
      const email = uniqueEmail('dup');
      expect((await onboard({ name: 'First', email })).status).toBe(201);

      const res = await onboard({
        name: 'Second',
        email: ` ${email.toUpperCase()} `,
      });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('MERCHANT_EMAIL_TAKEN');
      expect(await prisma.merchant.count({ where: { email } })).toBe(1);
    });

    it.each([
      ['no key', undefined],
      ['a wrong operator key', `${TEST_OPERATOR_KEY}x`],
    ])('answers 401 with %s', async (_label, key) => {
      const req = request(http).post('/v1/admin/merchants');
      if (key) req.set('authorization', bearer(key));
      const res = await req.send({ name: 'Nope', email: uniqueEmail() });
      expect(res.status).toBe(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
      expect(res.headers['www-authenticate']).toBe('Bearer');
    });

    it('answers 401 to a merchant key', async () => {
      const { key } = await onboardMerchant(http);
      const email = uniqueEmail();
      const res = await onboard({ name: 'Nope', email }, key);
      expect(res.status).toBe(401);
      expect(await prisma.merchant.count({ where: { email } })).toBe(0);
    });

    it('lists every invalid field', async () => {
      const res = await onboard({
        name: 'A',
        email: 'not-an-email',
        plan: 'gold',
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(
        res.body.errors.map((e: { path: string }) => e.path).sort(),
      ).toEqual(['body.email', 'body.name', 'body.plan']);
    });

    it('rejects a name longer than 100 characters', async () => {
      const res = await onboard({
        name: 'x'.repeat(101),
        email: uniqueEmail(),
      });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual([
        expect.objectContaining({ path: 'body.name' }),
      ]);
    });
  });

  describe('authentication (User Story 2)', () => {
    const me = (authorization?: string) => {
      const req = request(http).get('/v1/merchants/me');
      return authorization ? req.set('authorization', authorization) : req;
    };

    it('returns the merchant its own profile', async () => {
      const { merchant, key } = await onboardMerchant(http, {
        name: 'Profile',
      });
      const res = await me(bearer(key));
      expect(res.status).toBe(200);
      expect(res.body).toEqual(merchant);
    });

    it('answers every failure with the same 401', async () => {
      const { key, apiKeyId } = await onboardMerchant(http);
      const revoked = await onboardMerchant(http);
      await prisma.apiKey.update({
        where: { id: revoked.apiKeyId },
        data: { revokedAt: new Date() },
      });
      const unknown = `sk_test_${'0'.repeat(12)}_${'A'.repeat(43)}`;
      const wrongSecret = `${key.slice(0, 21)}${'B'.repeat(43)}`;

      const answers = await Promise.all([
        me(),
        me('Bearer'),
        me(`Basic ${key}`),
        me('Bearer sk_test_malformed'),
        me(bearer(unknown)),
        me(bearer(wrongSecret)),
        me(bearer(revoked.key)),
        me(bearer(TEST_OPERATOR_KEY)),
      ]);
      const shapes = answers.map((res) => ({
        status: res.status,
        authenticate: res.headers['www-authenticate'],
        body: { ...res.body, requestId: undefined },
      }));
      expect(new Set(shapes.map((s) => JSON.stringify(s))).size).toBe(1);
      expect(shapes[0]).toMatchObject({
        status: 401,
        authenticate: 'Bearer',
        body: { code: 'UNAUTHORIZED' },
      });
      // The valid key still works.
      expect((await me(bearer(key))).status).toBe(200);
      expect(apiKeyId).toEqual(expect.any(String));
    });

    it('keeps health checks and diagnostics public', async () => {
      expect((await request(http).get('/health/live')).status).toBe(200);
      expect(
        (await request(http).get('/v1/diagnostics/slow?ms=0')).status,
      ).toBe(200);
    });

    it('protects routes without any decorator, before rate limiting', async () => {
      // MerchantsController has no auth decorator: protected by default.
      const res = await me();
      expect(res.status).toBe(401);
      expect(res.headers['x-ratelimit-limit']).toBeUndefined();
    });

    it('records the last use once, then not again within a minute', async () => {
      const { key, apiKeyId } = await onboardMerchant(http);
      const lastUsed = () =>
        prisma.apiKey
          .findUniqueOrThrow({ where: { id: apiKeyId } })
          .then((row) => row.lastUsedAt);

      expect(await lastUsed()).toBeNull();
      await me(bearer(key)).expect(200);
      await expect.poll(lastUsed).toBeInstanceOf(Date);
      const first = await lastUsed();

      await me(bearer(key)).expect(200);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await lastUsed()).toEqual(first);
    });
  });
});
