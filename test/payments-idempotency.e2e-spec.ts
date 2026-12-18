import type { NestExpressApplication } from '@nestjs/platform-express';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import request from 'supertest';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { fingerprint } from '../src/shared/idempotency/fingerprint.js';
import { IDEMPOTENCY_WAIT } from '../src/shared/idempotency/idempotency.interceptor.js';
import { createTestApp } from './support/create-test-app.js';
import { bearer, onboardMerchant } from './support/merchants.js';
import { PAYMENT_BODY, postPayment } from './support/payments.js';

describe('Payment idempotency (e2e, User Story 2)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let prisma: PrismaService;
  let key: string;
  let merchantId: string;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    prisma = app.get(PrismaService);
    const merchant = await onboardMerchant(http);
    key = merchant.key;
    merchantId = merchant.merchant.id;
  });
  afterAll(() => app.close());

  const paymentsWithKey = (idempotencyKey: string, merchant = merchantId) =>
    prisma.payment.count({ where: { merchantId: merchant, idempotencyKey } });
  const scope = () => `merchant:${merchantId}`;

  it('replays the first answer, byte for byte, without creating anything', async () => {
    const k = randomUUID();
    const first = await postPayment(http, key, PAYMENT_BODY, k);
    const second = await postPayment(http, key, PAYMENT_BODY, k);

    expect(first.status).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.text).toBe(first.text);
    expect(await paymentsWithKey(k)).toBe(1);
  });

  it('treats reordered fields, spaces and a trailing slash as the same request', async () => {
    const k = randomUUID();
    const first = await postPayment(http, key, PAYMENT_BODY, k);
    const reordered = await postPayment(
      http,
      key,
      '{ "metadata": { "orderId": "1001" }, "description": "Order 1001",\n  "currency": "BRL", "amount": 1050 }',
      k,
    );
    const slash = await request(http)
      .post('/v1/payments/')
      .set('authorization', bearer(key))
      .set('idempotency-key', k)
      .send(PAYMENT_BODY);

    for (const res of [reordered, slash]) {
      expect(res.status).toBe(201);
      expect(res.headers['idempotent-replayed']).toBe('true');
      expect(res.text).toBe(first.text);
    }
  });

  it('rejects the key with a different body and changes nothing', async () => {
    const k = randomUUID();
    const first = await postPayment(http, key, PAYMENT_BODY, k);
    const other = await postPayment(
      http,
      key,
      { ...PAYMENT_BODY, amount: 2000 },
      k,
    );

    expect(other.status).toBe(422);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    // The 422 left the record intact: the original request still replays.
    const again = await postPayment(http, key, PAYMENT_BODY, k);
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.text).toBe(first.text);
    const stored = await prisma.payment.findUniqueOrThrow({
      where: { id: first.body.id as string },
    });
    expect(Number(stored.amount)).toBe(1050);
  });

  it('releases the key after a failed request, so a corrected retry runs', async () => {
    const k = randomUUID();
    const failed = await postPayment(
      http,
      key,
      { ...PAYMENT_BODY, amount: 0 },
      k,
    );
    expect(failed.status).toBe(400);

    const corrected = await postPayment(http, key, PAYMENT_BODY, k);
    expect(corrected.status).toBe(201);
    expect(corrected.headers['idempotent-replayed']).toBeUndefined();
    expect(await paymentsWithKey(k)).toBe(1);
  });

  it('keeps keys separate per merchant', async () => {
    const other = await onboardMerchant(http);
    const k = randomUUID();
    const mine = await postPayment(http, key, PAYMENT_BODY, k);
    const theirs = await postPayment(http, other.key, PAYMENT_BODY, k);

    expect(mine.status).toBe(201);
    expect(theirs.status).toBe(201);
    expect(theirs.headers['idempotent-replayed']).toBeUndefined();
    expect(theirs.body.id).not.toBe(mine.body.id);
  });

  it('keeps a payment key bound to its payment after the replay record expires', async () => {
    const k = randomUUID();
    const first = await postPayment(http, key, PAYMENT_BODY, k);
    const expire = () =>
      prisma.$executeRaw`UPDATE idempotency_keys
        SET expires_at = now() - interval '1 second'
        WHERE scope = ${scope()} AND key = ${k}`;

    await expire();
    const same = await postPayment(http, key, PAYMENT_BODY, k);
    expect(same.status).toBe(201);
    expect(same.headers['idempotent-replayed']).toBeUndefined();
    expect(same.body.id).toBe(first.body.id);

    await expire();
    const different = await postPayment(
      http,
      key,
      { ...PAYMENT_BODY, amount: 1 },
      k,
    );
    expect(different.status).toBe(422);
    expect(different.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    expect(await paymentsWithKey(k)).toBe(1);
  });

  it('recovers from a crash after the payment was saved (stale lock)', async () => {
    const k = randomUUID();
    const first = await postPayment(http, key, PAYMENT_BODY, k);
    // As if the server stopped after saving the payment, before the record.
    await prisma.$executeRaw`UPDATE idempotency_keys
      SET state = 'in_progress', lock_token = gen_random_uuid(),
          locked_at = now() - interval '61 seconds',
          response_status = NULL, response_body = NULL
      WHERE scope = ${scope()} AND key = ${k}`;

    const retry = await postPayment(http, key, PAYMENT_BODY, k);
    expect(retry.status).toBe(201);
    expect(retry.body.id).toBe(first.body.id);
    expect(await paymentsWithKey(k)).toBe(1);
  });

  it('answers 409 with Retry-After while the owner is still running', async () => {
    const k = randomUUID();
    await prisma.$executeRaw`INSERT INTO idempotency_keys
      (id, scope, key, fingerprint, state, lock_token, locked_at, expires_at)
      VALUES (uuidv7(), ${scope()}, ${k},
              ${fingerprint('POST', '/v1/payments', PAYMENT_BODY)},
              'in_progress', gen_random_uuid(), now(), now() + interval '1 day')`;
    const budget = IDEMPOTENCY_WAIT.budgetMs;
    IDEMPOTENCY_WAIT.budgetMs = 500;
    try {
      const res = await postPayment(http, key, PAYMENT_BODY, k);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_IN_PROGRESS');
      expect(res.headers['retry-after']).toBe('1');
      expect(await paymentsWithKey(k)).toBe(0);
    } finally {
      IDEMPOTENCY_WAIT.budgetMs = budget;
    }
  });

  it('executes 50 concurrent identical requests once and answers all alike', async () => {
    const k = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 50 }, () => postPayment(http, key, PAYMENT_BODY, k)),
    );

    expect(responses.map((r) => r.status)).toEqual(Array(50).fill(201));
    expect(new Set(responses.map((r) => r.text)).size).toBe(1);
    expect(
      responses.filter((r) => r.headers['idempotent-replayed'] === undefined),
    ).toHaveLength(1);
    expect(await paymentsWithKey(k)).toBe(1);
  });

  it('accepts exactly one of 10 concurrent different requests on one key', async () => {
    const k = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        postPayment(http, key, { ...PAYMENT_BODY, amount: 100 + i }, k),
      ),
    );
    const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, ...Array(9).fill(422)]);
    expect(await paymentsWithKey(k)).toBe(1);
    const winner = responses.find((r) => r.status === 201)!;
    const replay = await postPayment(
      http,
      key,
      { ...PAYMENT_BODY, amount: winner.body.amount as number },
      k,
    );
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.text).toBe(winner.text);
  });

  // SC-005 itself (p95 < 50 ms) is measured against the compose stack (T020).
  // Here other test files share the CPU, so this is only a smoke bound that
  // catches a replay doing real work again (a 10 s wait, a handler run).
  it('replays without doing the work again (median under 250 ms)', async () => {
    const k = randomUUID();
    await postPayment(http, key, PAYMENT_BODY, k);
    const times: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const start = performance.now();
      const res = await postPayment(http, key, PAYMENT_BODY, k);
      times.push(performance.now() - start);
      expect(res.status).toBe(201);
    }
    times.sort((a, b) => a - b);
    expect(times[times.length / 2]).toBeLessThan(250);
  });
});
