import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { SecretBox } from '../src/modules/webhooks/infrastructure/secret-box.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';

interface EndpointView {
  id: string;
  url: string;
  eventTypes: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
  secret?: string | null;
}

const URL_OK = 'https://shop.example/webhooks';

describe('Webhook endpoints (e2e, feature 005 US1 and US4)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let box: SecretBox;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    box = app.get(SecretBox);
  });
  afterAll(() => app.close());

  const api = (key: string, idempotencyKey?: string) => {
    const auth = <T extends request.Test>(req: T) => {
      req.set('authorization', bearer(key));
      if (idempotencyKey) req.set('idempotency-key', idempotencyKey);
      return req;
    };
    return {
      create: (body: object) =>
        auth(request(http).post('/v1/webhook-endpoints')).send(body),
      list: (query = '') =>
        auth(request(http).get(`/v1/webhook-endpoints${query}`)),
      get: (id: string) =>
        auth(request(http).get(`/v1/webhook-endpoints/${id}`)),
      update: (id: string, body: object) =>
        auth(request(http).patch(`/v1/webhook-endpoints/${id}`)).send(body),
      delete: (id: string) =>
        auth(request(http).delete(`/v1/webhook-endpoints/${id}`)),
      rotate: (id: string) =>
        auth(request(http).post(`/v1/webhook-endpoints/${id}/rotate-secret`)),
    };
  };

  it('registers an endpoint, shows its secret once and stores only its ciphertext', async () => {
    const { key } = await onboardMerchant(http);
    const res = await api(key).create({ url: URL_OK }).expect(201);
    const created = res.body as EndpointView;
    expect(res.headers['cache-control']).toBe('no-store');
    expect(created).toMatchObject({
      url: URL_OK,
      eventTypes: ['*'],
      status: 'enabled',
    });
    expect(created.secret).toMatch(/^whsec_/);

    const row = await prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(row.secretCiphertext).not.toContain(created.secret!.slice(6));
    expect(box.decrypt(row.secretCiphertext, created.id)).toBe(created.secret);

    for (const view of [
      (await api(key).get(created.id).expect(200)).body,
      ...(await api(key).list().expect(200)).body.data,
    ] as EndpointView[]) {
      expect(Object.keys(view).sort()).toEqual(
        ['createdAt', 'eventTypes', 'id', 'status', 'updatedAt', 'url'].sort(),
      );
    }
  });

  it('accepts explicit event types and rejects bad lists', async () => {
    const { key } = await onboardMerchant(http);
    const res = await api(key)
      .create({
        url: URL_OK,
        eventTypes: ['payment.captured', 'payment.failed'],
      })
      .expect(201);
    expect(res.body.eventTypes).toEqual(['payment.captured', 'payment.failed']);
    for (const eventTypes of [
      [],
      ['payment.unknown'],
      ['*', 'payment.created'],
      ['payment.created', 'payment.created'],
    ])
      await api(key).create({ url: URL_OK, eventTypes }).expect(400);
  });

  it.each([
    ['http://shop.example/webhooks', 422],
    ['https://127.0.0.1/hooks', 422],
    ['https://169.254.169.254/latest/meta-data', 422],
    ['https://[::1]/hooks', 422],
    ['https://localhost/hooks', 422],
    ['https://10.0.0.8:9200/', 422],
    ['not a url', 400],
    ['https://user:pass@shop.example/hooks', 400],
  ])('refuses %s with %i and registers nothing', async (url, status) => {
    const { key, merchant } = await onboardMerchant(http);
    const res = await api(key).create({ url }).expect(status);
    if (status === 422) expect(res.body.code).toBe('WEBHOOK_URL_NOT_ALLOWED');
    expect(
      await prisma.webhookEndpoint.count({
        where: { merchantId: merchant.id },
      }),
    ).toBe(0);
  });

  it('answers the URL error in pt-BR when asked', async () => {
    const { key } = await onboardMerchant(http);
    const res = await api(key)
      .create({ url: 'https://127.0.0.1/x' })
      .set('accept-language', 'pt-BR')
      .expect(422);
    expect(res.body.title).toBe('URL de webhook não permitida');
  });

  it('updates the URL, events and status, and refuses a blocked URL without changing anything', async () => {
    const { key } = await onboardMerchant(http);
    const { id } = (await api(key).create({ url: URL_OK }).expect(201))
      .body as EndpointView;
    const updated = (
      await api(key)
        .update(id, {
          url: 'https://shop.example/v2',
          eventTypes: ['payment.captured'],
          status: 'disabled',
        })
        .expect(200)
    ).body as EndpointView;
    expect(updated).toMatchObject({
      url: 'https://shop.example/v2',
      eventTypes: ['payment.captured'],
      status: 'disabled',
    });
    expect(updated).not.toHaveProperty('secret');

    const res = await api(key)
      .update(id, { url: 'https://192.168.0.10/x' })
      .expect(422);
    expect(res.body.code).toBe('WEBHOOK_URL_NOT_ALLOWED');
    expect((await api(key).get(id).expect(200)).body.url).toBe(
      'https://shop.example/v2',
    );
    await api(key).update(id, {}).expect(400);
    await api(key).update(id, { secret: 'whsec_x' }).expect(400);
  });

  it('rotates the secret: the new one is shown once and replaces the old one', async () => {
    const { key } = await onboardMerchant(http);
    const created = (await api(key).create({ url: URL_OK }).expect(201))
      .body as EndpointView;
    const rotated = await api(key).rotate(created.id).expect(200);
    expect(rotated.headers['cache-control']).toBe('no-store');
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect(rotated.body.secret).not.toBe(created.secret);
    const row = await prisma.webhookEndpoint.findUniqueOrThrow({
      where: { id: created.id },
    });
    expect(box.decrypt(row.secretCiphertext, created.id)).toBe(
      rotated.body.secret,
    );
  });

  it('deletes an endpoint: it disappears and a second delete is 404', async () => {
    const { key } = await onboardMerchant(http);
    const { id } = (await api(key).create({ url: URL_OK }).expect(201))
      .body as EndpointView;
    await api(key).delete(id).expect(204);
    await api(key).get(id).expect(404);
    expect((await api(key).list().expect(200)).body.data).toEqual([]);
    await api(key).delete(id).expect(404);
    await api(key).rotate(id).expect(404);
  });

  it('refuses an 11th endpoint with 409, even when two arrive at the same time', async () => {
    const { key, merchant } = await onboardMerchant(http);
    for (let i = 0; i < 9; i += 1)
      await api(key).create({ url: URL_OK }).expect(201);
    const results = await Promise.all([
      api(key).create({ url: URL_OK }),
      api(key).create({ url: URL_OK }),
    ]);
    expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe(
      'WEBHOOK_ENDPOINT_LIMIT',
    );
    expect(
      await prisma.webhookEndpoint.count({
        where: { merchantId: merchant.id, deletedAt: null },
      }),
    ).toBe(10);
  });

  it('lists newest first with cursor pagination', async () => {
    const { key } = await onboardMerchant(http);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1)
      ids.push(
        (
          (await api(key).create({ url: URL_OK }).expect(201))
            .body as EndpointView
        ).id,
      );
    const first = (await api(key).list('?limit=2').expect(200)).body;
    expect(first.data.map((e: EndpointView) => e.id)).toEqual([ids[2], ids[1]]);
    const second = (
      await api(key).list(`?limit=2&cursor=${first.nextCursor}`).expect(200)
    ).body;
    expect(second.data.map((e: EndpointView) => e.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
  });

  it('replays creation and rotation with secret: null, and never stores a secret (SC-009)', async () => {
    const { key, merchant } = await onboardMerchant(http);
    const createKey = randomUUID();
    const first = await api(key, createKey).create({ url: URL_OK }).expect(201);
    const replay = await api(key, createKey)
      .create({ url: URL_OK })
      .expect(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.body.secret).toBeNull();

    const rotateKey = randomUUID();
    await api(key, rotateKey).rotate(first.body.id).expect(200);
    const rotateReplay = await api(key, rotateKey)
      .rotate(first.body.id)
      .expect(200);
    expect(rotateReplay.body.secret).toBeNull();

    const stored = await prisma.idempotencyRecord.findMany({
      where: { scope: `merchant:${merchant.id}` },
    });
    expect(stored).toHaveLength(2);
    for (const record of stored)
      expect(record.responseBody).not.toContain('whsec_');
  });

  it("never lets a merchant read or change another merchant's endpoint (SC-006)", async () => {
    const owner = await onboardMerchant(http);
    const other = await onboardMerchant(http);
    const { id } = (await api(owner.key).create({ url: URL_OK }).expect(201))
      .body as EndpointView;
    await api(other.key).get(id).expect(404);
    await api(other.key).update(id, { status: 'disabled' }).expect(404);
    await api(other.key).rotate(id).expect(404);
    await api(other.key).delete(id).expect(404);
    expect((await api(other.key).list().expect(200)).body.data).toEqual([]);
    expect((await api(owner.key).get(id).expect(200)).body.status).toBe(
      'enabled',
    );
  });

  it('requires authentication', async () => {
    await request(http).get('/v1/webhook-endpoints').expect(401);
    await request(http)
      .post('/v1/webhook-endpoints')
      .send({ url: URL_OK })
      .expect(401);
  });
});
