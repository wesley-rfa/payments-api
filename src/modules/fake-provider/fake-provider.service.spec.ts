import type { AppConfigService } from '../../config/app-config.service.js';
import {
  FakeProviderRejectedError,
  FakeProviderUnavailableError,
} from './fake-provider.errors.js';
import { FakeProviderService } from './fake-provider.service.js';
import {
  FakeProviderStore,
  type NewOperation,
  type Operation,
  type OperationRecord,
} from './fake-provider.store.js';

class MemoryStore extends FakeProviderStore {
  rows: OperationRecord[] = [];
  exclusive<T>(
    _ref: string,
    work: (store: FakeProviderStore) => Promise<T>,
  ): Promise<T> {
    return work(this);
  }
  findByKey(key: string) {
    return Promise.resolve(
      this.rows.find((r) => r.idempotencyKey === key) ?? null,
    );
  }
  findForPayment(paymentReference: string, operation: Operation) {
    return Promise.resolve(
      this.rows.find(
        (r) =>
          r.paymentReference === paymentReference && r.operation === operation,
      ) ?? null,
    );
  }
  refundedTotal(paymentReference: string) {
    return Promise.resolve(
      this.rows
        .filter(
          (r) =>
            r.paymentReference === paymentReference &&
            r.operation === 'refund' &&
            r.outcome === 'succeeded',
        )
        .reduce((sum, r) => sum + r.amount, 0),
    );
  }
  record(operation: NewOperation) {
    const existing = this.rows.find(
      (r) => r.idempotencyKey === operation.idempotencyKey,
    );
    if (existing) return Promise.resolve({ record: existing, inserted: false });
    const record = { ...operation, id: `op-${this.rows.length + 1}` };
    this.rows.push(record);
    return Promise.resolve({ record, inserted: true });
  }
}

const PAYMENT = 'pay-1';
const request = (operation: Operation, payment = PAYMENT) => ({
  idempotencyKey: `${payment}:${operation}`,
  paymentReference: payment,
  amount: 1050,
  currency: 'BRL',
});

function setup() {
  const store = new MemoryStore();
  const config = {
    get: (key: string) =>
      ({ FAKE_PROVIDER_LATENCY_MS: 50, PROVIDER_TIMEOUT_MS: 2000 })[key],
  } as unknown as AppConfigService;
  const provider = new FakeProviderService(store, config);
  const delays: number[] = [];
  provider.delay = (ms) => {
    delays.push(ms);
    return Promise.resolve();
  };
  return { store, provider, delays };
}

describe('FakeProviderService', () => {
  it.each([
    ['pm_test_success', 'succeeded', null],
    ['pm_test_declined', 'declined', 'card_declined'],
    ['pm_test_insufficient_funds', 'declined', 'insufficient_funds'],
  ])('authorizes %s as %s', async (token, outcome, declineCode) => {
    const { provider, store, delays } = setup();
    await expect(
      provider.authorize(request('authorize'), token),
    ).resolves.toEqual({
      outcome,
      declineCode,
      reference: 'op-1',
      paymentMethod: token,
    });
    expect(store.rows).toHaveLength(1);
    expect(delays).toEqual([50]);
  });

  it('is unavailable for pm_test_provider_unavailable and records nothing', async () => {
    const { provider, store } = setup();
    for (let i = 0; i < 3; i += 1) {
      await expect(
        provider.authorize(
          request('authorize'),
          'pm_test_provider_unavailable',
        ),
      ).rejects.toBeInstanceOf(FakeProviderUnavailableError);
    }
    expect(store.rows).toHaveLength(0);
  });

  it('fails the first pm_test_flaky call only', async () => {
    const { provider } = setup();
    await expect(
      provider.authorize(request('authorize'), 'pm_test_flaky'),
    ).rejects.toBeInstanceOf(FakeProviderUnavailableError);
    await expect(
      provider.authorize(request('authorize'), 'pm_test_flaky'),
    ).resolves.toMatchObject({ outcome: 'succeeded' });
  });

  it('records pm_test_timeout at once but answers the first call late', async () => {
    const { provider, store, delays } = setup();
    await provider.authorize(request('authorize'), 'pm_test_timeout');
    expect(store.rows).toHaveLength(1);
    expect(delays).toEqual([50, 2500]);
    await provider.authorize(request('authorize'), 'pm_test_timeout');
    expect(delays).toEqual([50, 2500, 50]);
  });

  it('replays the recorded outcome for a known key, whatever the token', async () => {
    const { provider, store } = setup();
    await provider.authorize(request('authorize'), 'pm_test_success');
    await expect(
      provider.authorize(request('authorize'), 'pm_test_declined'),
    ).resolves.toMatchObject({
      outcome: 'succeeded',
      paymentMethod: 'pm_test_success',
    });
    expect(store.rows).toHaveLength(1);
  });

  it('rejects an unknown payment method', async () => {
    const { provider } = setup();
    await expect(
      provider.authorize(request('authorize'), '4242424242424242'),
    ).rejects.toBeInstanceOf(FakeProviderRejectedError);
  });

  it('captures and voids only a successful authorization, never both', async () => {
    const { provider } = setup();
    await expect(provider.capture(request('capture'))).rejects.toThrow(
      /no successful authorization/,
    );

    await provider.authorize(request('authorize'), 'pm_test_success');
    await expect(provider.capture(request('capture'))).resolves.toEqual({
      reference: 'op-2',
    });
    await expect(provider.capture(request('capture'))).resolves.toEqual({
      reference: 'op-2',
    });
    await expect(provider.void(request('void'))).rejects.toThrow(
      /already captured/,
    );

    const other = 'pay-2';
    await provider.authorize(request('authorize', other), 'pm_test_success');
    await expect(provider.void(request('void', other))).resolves.toEqual({
      reference: 'op-4',
      released: true,
    });
    await expect(provider.capture(request('capture', other))).rejects.toThrow(
      /already voided/,
    );
  });

  it('refuses to capture a declined authorization', async () => {
    const { provider } = setup();
    await provider.authorize(request('authorize'), 'pm_test_declined');
    await expect(provider.capture(request('capture'))).rejects.toBeInstanceOf(
      FakeProviderRejectedError,
    );
  });

  it('voids with no effect when nothing was authorized, and then refuses an authorization', async () => {
    const { provider } = setup();
    await expect(provider.void(request('void'))).resolves.toEqual({
      reference: 'op-1',
      released: false,
    });
    await expect(
      provider.authorize(request('authorize'), 'pm_test_success'),
    ).rejects.toThrow(/already voided/);
  });

  it('fails the next calls of an operation on request (test switch)', async () => {
    const { provider, store, delays } = setup();
    await provider.authorize(request('authorize'), 'pm_test_success');

    provider.failNextCalls('capture', 1, 'unavailable');
    await expect(provider.capture(request('capture'))).rejects.toBeInstanceOf(
      FakeProviderUnavailableError,
    );
    expect(store.rows).toHaveLength(1);

    provider.failNextCalls('capture', 1, 'timeout');
    await provider.capture(request('capture'));
    expect(store.rows).toHaveLength(2);
    expect(delays.at(-1)).toBe(2500);
    await provider.capture(request('capture'));
    expect(delays.at(-1)).toBe(50);
  });
});

describe('FakeProviderService settled markers', () => {
  it('marks refusals that mean the payment is already finished', async () => {
    const { provider } = setup();
    await provider.authorize(request('authorize'), 'pm_test_success');
    await provider.capture(request('capture'));
    await expect(provider.void(request('void'))).rejects.toMatchObject({
      settled: 'captured',
    });

    const other = 'pay-2';
    await provider.void(request('void', other));
    await expect(
      provider.authorize(request('authorize', other), 'pm_test_success'),
    ).rejects.toMatchObject({ settled: 'voided' });
    await expect(
      provider.capture(request('capture', other)),
    ).rejects.toMatchObject({
      settled: 'voided',
    });
  });
});

describe('FakeProviderService refunds (feature 006)', () => {
  const refund = (key: string, amount: number) => ({
    idempotencyKey: `${key}:refund`,
    paymentReference: PAYMENT,
    amount,
    currency: 'BRL',
  });

  async function captured(token: string) {
    const env = setup();
    await env.provider.authorize(request('authorize'), token);
    await env.provider.capture(request('capture'));
    env.delays.length = 0;
    return env;
  }

  it('refunds part of a captured payment, then the rest', async () => {
    const { provider, store } = await captured('pm_test_success');
    await expect(provider.refund(refund('r1', 1000))).resolves.toEqual({
      outcome: 'succeeded',
      reference: 'op-3',
    });
    await expect(provider.refund(refund('r2', 50))).resolves.toMatchObject({
      outcome: 'succeeded',
    });
    expect(await store.refundedTotal(PAYMENT)).toBe(1050);
  });

  it('answers a repeated key with the same refund and counts it once', async () => {
    const { provider, store } = await captured('pm_test_success');
    const first = await provider.refund(refund('r1', 600));
    await expect(provider.refund(refund('r1', 600))).resolves.toEqual(first);
    expect(await store.refundedTotal(PAYMENT)).toBe(600);
  });

  it('refuses more than it captured, and a payment it never captured', async () => {
    const { provider } = await captured('pm_test_success');
    await provider.refund(refund('r1', 1000));
    await expect(provider.refund(refund('r2', 51))).rejects.toBeInstanceOf(
      FakeProviderRejectedError,
    );
    const fresh = setup();
    await fresh.provider.authorize(request('authorize'), 'pm_test_success');
    await expect(
      fresh.provider.refund(refund('r3', 10)),
    ).rejects.toBeInstanceOf(FakeProviderRejectedError);
  });

  it('declines refunds of pm_test_refund_declined and records the decline', async () => {
    const { provider, store } = await captured('pm_test_refund_declined');
    await expect(provider.refund(refund('r1', 100))).resolves.toMatchObject({
      outcome: 'declined',
    });
    expect(await store.refundedTotal(PAYMENT)).toBe(0);
  });

  it('is unavailable for refunds of pm_test_refund_unavailable and records nothing', async () => {
    const { provider, store } = await captured('pm_test_refund_unavailable');
    await expect(provider.refund(refund('r1', 100))).rejects.toBeInstanceOf(
      FakeProviderUnavailableError,
    );
    expect(store.rows.filter((r) => r.operation === 'refund')).toHaveLength(0);
  });

  it('records a pm_test_refund_timeout refund at once but answers late', async () => {
    const { provider, store, delays } = await captured(
      'pm_test_refund_timeout',
    );
    await provider.refund(refund('r1', 100));
    expect(await store.refundedTotal(PAYMENT)).toBe(100);
    expect(delays).toEqual([50, 2500]);
    await provider.refund(refund('r1', 100));
    expect(delays).toEqual([50, 2500, 50]);
  });

  it('fails the next refund calls on request (test switch)', async () => {
    const { provider } = await captured('pm_test_success');
    provider.failNextCalls('refund', 1, 'unavailable');
    await expect(provider.refund(refund('r1', 100))).rejects.toBeInstanceOf(
      FakeProviderUnavailableError,
    );
    await expect(provider.refund(refund('r1', 100))).resolves.toMatchObject({
      outcome: 'succeeded',
    });
  });
});
