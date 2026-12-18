import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';
import {
  bearer,
  type OnboardedMerchant,
  onboardMerchant,
} from './support/merchants.js';
import {
  confirmWith,
  PAYMENT_BODY,
  paymentAction,
  postPayment,
} from './support/payments.js';

/** The parts of a Problem Details body that may legitimately differ. */
const comparable = (res: request.Response) => ({
  status: res.status,
  body: { ...res.body, requestId: undefined, instance: undefined },
});

describe('Tenant isolation (e2e, User Story 4)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let a: OnboardedMerchant;
  let b: OnboardedMerchant;
  let bSecond: { id: string; key: string };

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    a = await onboardMerchant(http, { name: 'Merchant A' });
    b = await onboardMerchant(http, { name: 'Merchant B' });
    // B has two active keys, so a revoke would succeed if A could reach it.
    bSecond = (
      await request(http)
        .post('/v1/api-keys')
        .set('authorization', bearer(b.key))
    ).body;
  });
  afterAll(() => app.close());

  const asA = {
    rotate: (id: string) =>
      request(http)
        .post(`/v1/api-keys/${id}/rotate`)
        .set('authorization', bearer(a.key)),
    revoke: (id: string) =>
      request(http)
        .delete(`/v1/api-keys/${id}`)
        .set('authorization', bearer(a.key)),
  };

  it.each([
    ['rotate', asA.rotate],
    ['revoke', asA.revoke],
  ])(
    "answers %s of B's key exactly like an unknown id, and leaves it unchanged",
    async (_action, call) => {
      const foreign = await call(b.apiKeyId);
      const unknown = await call(randomUUID());

      expect(foreign.status).toBe(404);
      expect(foreign.body.code).toBe('RESOURCE_NOT_FOUND');
      expect(comparable(foreign)).toEqual(comparable(unknown));

      const row = await prisma.apiKey.findUniqueOrThrow({
        where: { id: b.apiKeyId },
      });
      expect(row.revokedAt).toBeNull();
      await request(http)
        .get('/v1/merchants/me')
        .set('authorization', bearer(b.key))
        .expect(200);
    },
  );

  it("never lists B's keys for A", async () => {
    const res = await request(http)
      .get('/v1/api-keys?limit=100')
      .set('authorization', bearer(a.key))
      .expect(200);
    const ids = (res.body.data as { id: string }[]).map((k) => k.id);
    expect(ids).toEqual([a.apiKeyId]);
    expect(ids).not.toContain(b.apiKeyId);
    expect(ids).not.toContain(bSecond.id);
  });

  it("shows A its own profile, never B's", async () => {
    const res = await request(http)
      .get('/v1/merchants/me')
      .set('authorization', bearer(a.key))
      .expect(200);
    expect(res.body.id).toBe(a.merchant.id);
  });

  it.each([
    ['rotate', asA.rotate],
    ['revoke', asA.revoke],
  ])('rejects a malformed key id on %s', async (_action, call) => {
    const res = await call('not-a-uuid');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors[0].path).toBe('params.id');
  });

  describe('payments', () => {
    let bPayment: string;

    beforeAll(async () => {
      bPayment = (await postPayment(http, b.key, PAYMENT_BODY)).body
        .id as string;
    });

    it("answers a read of B's payment exactly like an unknown id", async () => {
      const read = (id: string) =>
        request(http)
          .get(`/v1/payments/${id}`)
          .set('authorization', bearer(a.key));
      const foreign = await read(bPayment);
      const unknown = await read(randomUUID());

      expect(foreign.status).toBe(404);
      expect(foreign.body.code).toBe('RESOURCE_NOT_FOUND');
      expect(comparable(foreign)).toEqual(comparable(unknown));
    });

    it("never lists B's payments for A", async () => {
      await postPayment(http, a.key, PAYMENT_BODY);
      const res = await request(http)
        .get('/v1/payments?limit=100')
        .set('authorization', bearer(a.key))
        .expect(200);
      const ids = (res.body.data as { id: string }[]).map((p) => p.id);
      expect(ids.length).toBeGreaterThan(0);
      expect(ids).not.toContain(bPayment);
    });

    it('gives A and B separate payments for the same idempotency key', async () => {
      const k = randomUUID();
      const fromA = await postPayment(http, a.key, PAYMENT_BODY, k);
      const fromB = await postPayment(http, b.key, PAYMENT_BODY, k);
      expect([fromA.status, fromB.status]).toEqual([201, 201]);
      expect(fromB.headers['idempotent-replayed']).toBeUndefined();
      expect(fromA.body.id).not.toBe(fromB.body.id);
    });

    describe("transitions and history of B's payment (SC-006)", () => {
      let bAuthorized: string;

      beforeAll(async () => {
        bAuthorized = (await postPayment(http, b.key, PAYMENT_BODY)).body
          .id as string;
        await confirmWith(http, b.key, bAuthorized, 'pm_test_success');
      });

      const asAOn = {
        confirm: (id: string) =>
          confirmWith(http, a.key, id, 'pm_test_success'),
        capture: (id: string) => paymentAction(http, a.key, id, 'capture'),
        cancel: (id: string) => paymentAction(http, a.key, id, 'cancel'),
        events: (id: string) =>
          request(http)
            .get(`/v1/payments/${id}/events`)
            .set('authorization', bearer(a.key)),
      };

      it.each(['confirm', 'capture', 'cancel', 'events'] as const)(
        'answers %s exactly like an unknown id and changes nothing',
        async (action) => {
          // A pending payment for confirm, an authorized one for capture and cancel.
          const target = action === 'confirm' ? bPayment : bAuthorized;
          const before = await prisma.payment.findUniqueOrThrow({
            where: { id: target },
          });
          const eventsBefore = await prisma.paymentEvent.count({
            where: { paymentId: target },
          });

          const foreign = await asAOn[action](target);
          const unknown = await asAOn[action](randomUUID());

          expect(foreign.status).toBe(404);
          expect(foreign.body.code).toBe('RESOURCE_NOT_FOUND');
          expect(comparable(foreign)).toEqual(comparable(unknown));
          expect(
            await prisma.payment.findUniqueOrThrow({ where: { id: target } }),
          ).toEqual(before);
          expect(
            await prisma.paymentEvent.count({ where: { paymentId: target } }),
          ).toBe(eventsBefore);
          expect(
            await prisma.fakeProviderOperation.count({
              where: {
                paymentReference: target,
                operation: { not: 'authorize' },
              },
            }),
          ).toBe(0);
        },
      );
    });
  });
});
