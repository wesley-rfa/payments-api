import { AppException } from '../../../shared/errors/app.exception.js';
import { newPayment } from '../domain/payment.js';
import {
  type AuthorizeResult,
  PaymentProvider,
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../domain/ports.js';
import { MemoryPayments } from '../testing/memory-payments.spec-helper.js';
import { ConfirmPayment } from './confirm-payment.js';

class StubProvider extends PaymentProvider {
  authorize = vi.fn<PaymentProvider['authorize']>();
  capture = vi.fn<PaymentProvider['capture']>().mockResolvedValue(undefined);
  void = vi.fn<PaymentProvider['void']>().mockResolvedValue(undefined);
}

const AUTHORIZED: AuthorizeResult = {
  outcome: 'succeeded',
  reference: 'op-1',
  paymentMethod: 'pm_test_success',
};

async function setup() {
  const payments = new MemoryPayments();
  const provider = new StubProvider();
  const { payment } = await payments.create(
    'm1',
    'k1',
    newPayment({ amount: 1050, currency: 'BRL' }),
  );
  return { payments, provider, payment };
}

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );

describe('ConfirmPayment', () => {
  it('authorizes and records the reference, method and history', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockResolvedValue(AUTHORIZED);
    const confirmed = await new ConfirmPayment(payments, provider).execute(
      'm1',
      payment.id,
      'pm_test_success',
    );
    expect(confirmed).toMatchObject({
      status: 'authorized',
      providerReference: 'op-1',
      paymentMethod: 'pm_test_success',
      authorizedAt: expect.any(Date),
    });
    expect(provider.authorize).toHaveBeenCalledWith(
      { id: payment.id, amount: 1050, currency: 'BRL' },
      'pm_test_success',
    );
    expect(payments.events.map((e) => e.type)).toEqual([
      'created',
      'authorized',
    ]);
  });

  it('fails a declined payment with the provider’s recorded method', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockResolvedValue({
      outcome: 'declined',
      declineCode: 'insufficient_funds',
      reference: 'op-1',
      paymentMethod: 'pm_test_insufficient_funds',
    });
    const failed = await new ConfirmPayment(payments, provider).execute(
      'm1',
      payment.id,
      'pm_test_success',
    );
    expect(failed).toMatchObject({
      status: 'failed',
      failureCode: 'insufficient_funds',
      paymentMethod: 'pm_test_insufficient_funds',
      providerReference: null,
    });
  });

  it('rejects a second confirm with the current status, without calling the provider', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockResolvedValue(AUTHORIZED);
    const confirm = new ConfirmPayment(payments, provider);
    await confirm.execute('m1', payment.id, 'pm_test_success');
    const error = await errorOf(
      confirm.execute('m1', payment.id, 'pm_test_success'),
    );
    expect(error).toBeInstanceOf(AppException);
    expect(error).toMatchObject({
      code: 'PAYMENT_INVALID_TRANSITION',
      params: { currentStatus: 'authorized', action: 'confirm' },
    });
    expect(provider.authorize).toHaveBeenCalledTimes(1);
  });

  it('answers 404 for another merchant’s payment', async () => {
    const { payments, provider, payment } = await setup();
    const error = await errorOf(
      new ConfirmPayment(payments, provider).execute(
        'm2',
        payment.id,
        'pm_test_success',
      ),
    );
    expect(error).toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(provider.authorize).not.toHaveBeenCalled();
  });

  it('leaves the payment pending when the provider is unavailable', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockRejectedValue(
      new ProviderUnavailableError('timeout'),
    );
    const error = await errorOf(
      new ConfirmPayment(payments, provider).execute(
        'm1',
        payment.id,
        'pm_test_timeout',
      ),
    );
    expect(error).toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
      retryAfterSeconds: 1,
    });
    expect((await payments.findById('m1', payment.id))!.status).toBe('pending');
    expect(payments.events).toHaveLength(1);
  });

  it('lets a provider refusal through as an unexpected error', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockRejectedValue(
      new ProviderRejectedError('payment already voided'),
    );
    await expect(
      new ConfirmPayment(payments, provider).execute(
        'm1',
        payment.id,
        'pm_test_success',
      ),
    ).rejects.toBeInstanceOf(ProviderRejectedError);
  });
});
