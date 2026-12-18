import type { AppConfigService } from '../../../config/app-config.service.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import { NOT_YET_PROCESSED, type Payment } from '../domain/payment.js';
import {
  PaymentProvider,
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../domain/ports.js';
import { MemoryRefunds } from '../testing/memory-refunds.spec-helper.js';
import { CreateRefund } from './create-refund.js';
import { FinishRefund } from './finish-refund.js';

class StubProvider extends PaymentProvider {
  authorize = vi.fn<PaymentProvider['authorize']>();
  capture = vi.fn<PaymentProvider['capture']>();
  void = vi.fn<PaymentProvider['void']>();
  refund = vi
    .fn<PaymentProvider['refund']>()
    .mockResolvedValue({ outcome: 'succeeded', reference: 'op-r' });
}

const NOW = new Date('2026-12-18T12:00:00.000Z');
const PAYMENT: Payment = {
  ...NOT_YET_PROCESSED,
  id: 'pay-1',
  merchantId: 'm1',
  amount: 1_000,
  currency: 'BRL',
  status: 'captured',
  description: null,
  metadata: {},
  idempotencyKey: 'k',
  paymentMethod: 'pm_test_success',
  providerReference: 'op-1',
  authorizedAt: NOW,
  capturedAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
};

function setup(payment: Partial<Payment> = {}, maxAttempts = 3) {
  const refunds = new MemoryRefunds({ ...PAYMENT, ...payment });
  const provider = new StubProvider();
  const config = {
    get: (key: string) =>
      ({
        PROVIDER_TIMEOUT_MS: 2_000,
        PROVIDER_MAX_RETRIES: 2,
        REFUND_MAX_ATTEMPTS: maxAttempts,
        REFUND_RETRY_BASE_MS: 1_000,
        REFUND_RETRY_MAX_MS: 4_000,
      })[key],
  } as unknown as AppConfigService;
  const finish = new FinishRefund(refunds, provider, config);
  const create = new CreateRefund(refunds, finish);
  const refund = (key: string, amount?: number) =>
    create.execute('m1', 'pay-1', key, amount === undefined ? {} : { amount });
  return { refunds, provider, finish, refund };
}

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );

describe('CreateRefund', () => {
  it('refunds part of the payment and finishes it in the request', async () => {
    const { refunds, provider, refund } = setup();
    const result = await refund('r1', 400);
    expect(result).toMatchObject({
      finished: true,
      refund: { amount: 400, status: 'succeeded', attempts: 1 },
    });
    expect(provider.refund).toHaveBeenCalledWith(
      { id: 'pay-1', amount: 400, currency: 'BRL' },
      { id: result.refund.id, amount: 400 },
    );
    expect(refunds.payment).toMatchObject({
      status: 'captured',
      refundedAmount: 400,
    });
  });

  it('refunds everything left when the amount is omitted', async () => {
    const { refunds, refund } = setup();
    await refund('r1', 400);
    await expect(refund('r2')).resolves.toMatchObject({
      refund: { amount: 600 },
    });
    expect(refunds.payment).toMatchObject({
      status: 'refunded',
      refundedAmount: 1_000,
    });
  });

  it('answers 409 REFUND_EXCEEDS_REFUNDABLE with the refundable amount', async () => {
    const { refund } = setup();
    await refund('r1', 700);
    const error = await errorOf(refund('r2', 301));
    expect(error).toBeInstanceOf(AppException);
    expect(error).toMatchObject({
      code: 'REFUND_EXCEEDS_REFUNDABLE',
      details: { refundableAmount: 300 },
    });
  });

  it.each(['pending', 'authorized', 'failed', 'canceled'] as const)(
    'refuses a %s payment as an invalid transition',
    async (status) => {
      const { refund } = setup({ status });
      await expect(errorOf(refund('r1'))).resolves.toMatchObject({
        code: 'PAYMENT_INVALID_TRANSITION',
        params: { currentStatus: status, action: 'refund' },
      });
    },
  );

  it('does not find another merchant’s payment', async () => {
    const { refunds } = setup({ merchantId: 'm2' });
    const { finish } = setup();
    const create = new CreateRefund(refunds, finish);
    await expect(
      errorOf(create.execute('m1', 'pay-1', 'r1', {})),
    ).resolves.toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('answers a repeated key with the same refund, without calling the provider again', async () => {
    const { provider, refund } = setup();
    const first = await refund('r1', 400);
    await expect(refund('r1', 400)).resolves.toEqual(first);
    expect(provider.refund).toHaveBeenCalledTimes(1);
    await expect(errorOf(refund('r1', 401))).resolves.toMatchObject({
      code: 'IDEMPOTENCY_KEY_MISMATCH',
    });
  });

  it('fails a declined refund and releases its amount', async () => {
    const { provider, refund } = setup();
    provider.refund.mockResolvedValueOnce({
      outcome: 'declined',
      reference: 'op',
    });
    await expect(refund('r1')).resolves.toMatchObject({
      finished: true,
      refund: { status: 'failed', failureCode: 'refund_declined' },
    });
    await expect(refund('r2')).resolves.toMatchObject({
      refund: { amount: 1_000 },
    });
  });

  it('fails a refund the provider rejects, as declined', async () => {
    const { provider, refund } = setup();
    provider.refund.mockRejectedValueOnce(
      new ProviderRejectedError('not captured'),
    );
    await expect(refund('r1')).resolves.toMatchObject({
      refund: { status: 'failed', failureCode: 'refund_declined' },
    });
  });

  it.each(['unavailable', 'timeout'] as const)(
    'keeps a refund pending (202) when the provider is %s',
    async (reason) => {
      const { provider, refund } = setup();
      provider.refund.mockRejectedValueOnce(
        new ProviderUnavailableError(reason),
      );
      await expect(refund('r1')).resolves.toMatchObject({
        finished: false,
        refund: { status: 'pending', attempts: 1 },
      });
    },
  );

  it('answers the pending refund when finishing throws (busy lock), never an error', async () => {
    const { refunds, refund } = setup();
    refunds.failFinish = new AppException('SERVICE_UNAVAILABLE');
    await expect(refund('r1', 100)).resolves.toMatchObject({
      finished: false,
      refund: { status: 'pending', amount: 100 },
    });
  });
});

describe('FinishRefund', () => {
  it('gives up after the last attempt only when the provider was unavailable', async () => {
    const { refunds, provider, finish, refund } = setup({}, 2);
    provider.refund.mockRejectedValue(
      new ProviderUnavailableError('unavailable'),
    );
    const { refund: pending } = await refund('r1');
    const row = refunds.rows[0];
    row.leaseToken = 'worker';
    await expect(
      finish.execute({
        refund: { ...pending, attempts: 1 },
        leaseToken: 'worker',
      }),
    ).resolves.toMatchObject({
      status: 'failed',
      failureCode: 'provider_unavailable',
    });
  });

  it('never gives up after an earlier timeout, even when the last attempt is unavailable', async () => {
    const { refunds, provider, finish, refund } = setup({}, 2);
    provider.refund.mockRejectedValueOnce(
      new ProviderUnavailableError('timeout'),
    );
    const { refund: pending } = await refund('r1');
    expect(refunds.rows[0].lastError).toBe('timeout');
    provider.refund.mockRejectedValueOnce(
      new ProviderUnavailableError('unavailable'),
    );
    refunds.rows[0].leaseToken = 'worker';
    await expect(
      finish.execute({
        refund: { ...pending, attempts: 1, lastError: 'timeout' },
        leaseToken: 'worker',
      }),
    ).resolves.toMatchObject({ status: 'pending', attempts: 2 });
    expect(refunds.rows[0].lastError).toBe('timeout');
  });

  it('keeps a refund whose last attempt timed out pending', async () => {
    const { refunds, provider, finish, refund } = setup({}, 2);
    provider.refund.mockRejectedValue(new ProviderUnavailableError('timeout'));
    const { refund: pending } = await refund('r1');
    refunds.rows[0].leaseToken = 'worker';
    await expect(
      finish.execute({
        refund: { ...pending, attempts: 1 },
        leaseToken: 'worker',
      }),
    ).resolves.toMatchObject({ status: 'pending', attempts: 2 });
  });

  it('computes the leases from the provider budget', () => {
    const { finish } = setup();
    // 3 calls of 2 s + 100 + 200 ms of backoff + 15 s; the request adds 3 s of lock wait.
    expect(finish.workerLeaseMs()).toBe(21_300);
    expect(finish.requestLeaseMs()).toBe(24_300);
  });
});
