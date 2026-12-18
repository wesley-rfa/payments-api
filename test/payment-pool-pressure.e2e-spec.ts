import type { NestExpressApplication } from '@nestjs/platform-express';
import { createTestApp } from './support/create-test-app.js';
import { onboardMerchant } from './support/merchants.js';
import {
  confirmWith,
  createdPaymentId,
  paymentAction,
} from './support/payments.js';

/**
 * SC-007: twice as many concurrent transitions as the pool has connections
 * get a definite answer, never a 500. Its own file, because the pool size is
 * read when the app module is loaded. Whether some requests get 503 here
 * depends on timing; test/payments-repository.e2e-spec.ts proves the pool
 * timeout answer (503, not 500) deterministically.
 */
describe('Transitions under pool pressure (e2e, SC-007)', () => {
  const POOL = 4;
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;
  let key: string;

  beforeAll(async () => {
    app = await createTestApp({
      DATABASE_POOL_MAX: String(POOL),
      // Each transition holds a connection through the provider call, so
      // with 1.5 s calls the later requests outwait the 2 s pool timeout.
      FAKE_PROVIDER_LATENCY_MS: '1500',
    });
    http = app.getHttpServer();
    key = (await onboardMerchant(http)).key;
  });
  afterAll(() => app.close());

  const authorized = async () => {
    const id = await createdPaymentId(http, key);
    expect((await confirmWith(http, key, id, 'pm_test_success')).status).toBe(
      200,
    );
    return id;
  };

  it(`${POOL * 2} transitions on one payment and ${POOL * 2} on different payments`, async () => {
    const shared = await authorized();
    // One at a time: the setup itself must not run out of connections.
    const others: string[] = [];
    for (let i = 0; i < POOL * 2; i += 1) others.push(await authorized());
    const started = Date.now();
    const responses = await Promise.all([
      ...Array.from({ length: POOL * 2 }, () =>
        paymentAction(http, key, shared, 'capture'),
      ),
      ...others.map((id) => paymentAction(http, key, id, 'capture')),
    ]);
    const elapsed = Date.now() - started;
    const codes = responses.map((r) => r.status);
    for (const res of responses) {
      expect([200, 409, 503], JSON.stringify(res.body)).toContain(res.status);
      if (res.status === 503) expect(res.headers['retry-after']).toBe('1');
    }
    expect(codes.filter((c) => c === 200).length).toBeGreaterThanOrEqual(1);
    expect(elapsed).toBeLessThan(15_000);
  }, 60_000);
});
