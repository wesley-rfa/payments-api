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
import { ListPaymentEvents } from './list-payment-events.js';
import { CancelPayment, CapturePayment } from './settle-payment.js';

class StubProvider extends PaymentProvider {
  authorize = vi.fn<PaymentProvider['authorize']>();
  capture = vi.fn<PaymentProvider['capture']>().mockResolvedValue(undefined);
  void = vi.fn<PaymentProvider['void']>().mockResolvedValue(undefined);
  refund = vi.fn<PaymentProvider['refund']>();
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

describe('CapturePayment and CancelPayment', () => {
  async function authorized() {
    const ctx = await setup();
    ctx.provider.authorize.mockResolvedValue(AUTHORIZED);
    await new ConfirmPayment(ctx.payments, ctx.provider).execute(
      'm1',
      ctx.payment.id,
      'pm_test_success',
    );
    return ctx;
  }

  it('captures an authorized payment', async () => {
    const { payments, provider, payment } = await authorized();
    const captured = await new CapturePayment(payments, provider).execute(
      'm1',
      payment.id,
    );
    expect(captured).toMatchObject({
      status: 'captured',
      capturedAt: expect.any(Date),
    });
    expect(provider.capture).toHaveBeenCalledWith({
      id: payment.id,
      amount: 1050,
      currency: 'BRL',
    });
    expect(payments.events.map((e) => e.type)).toEqual([
      'created',
      'authorized',
      'captured',
    ]);
  });

  it('cancels an authorized payment and voids it at the provider', async () => {
    const { payments, provider, payment } = await authorized();
    const canceled = await new CancelPayment(payments, provider).execute(
      'm1',
      payment.id,
    );
    expect(canceled).toMatchObject({
      status: 'canceled',
      canceledAt: expect.any(Date),
    });
    expect(provider.void).toHaveBeenCalledTimes(1);
  });

  it('voids at the provider when canceling a pending payment too (FR-008)', async () => {
    const { payments, provider, payment } = await setup();
    await new CancelPayment(payments, provider).execute('m1', payment.id);
    expect(provider.void).toHaveBeenCalledTimes(1);
  });

  it('refuses to capture a pending payment without calling the provider', async () => {
    const { payments, provider, payment } = await setup();
    const error = await errorOf(
      new CapturePayment(payments, provider).execute('m1', payment.id),
    );
    expect(error).toMatchObject({
      code: 'PAYMENT_INVALID_TRANSITION',
      params: { currentStatus: 'pending', action: 'capture' },
    });
    expect(provider.capture).not.toHaveBeenCalled();
  });

  it('refuses to cancel a captured payment', async () => {
    const { payments, provider, payment } = await authorized();
    await new CapturePayment(payments, provider).execute('m1', payment.id);
    const error = await errorOf(
      new CancelPayment(payments, provider).execute('m1', payment.id),
    );
    expect(error).toMatchObject({
      code: 'PAYMENT_INVALID_TRANSITION',
      params: { currentStatus: 'captured', action: 'cancel' },
    });
    expect(provider.void).not.toHaveBeenCalled();
  });

  it('keeps the payment authorized when the capture times out', async () => {
    const { payments, provider, payment } = await authorized();
    provider.capture.mockRejectedValueOnce(
      new ProviderUnavailableError('timeout'),
    );
    const error = await errorOf(
      new CapturePayment(payments, provider).execute('m1', payment.id),
    );
    expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect((await payments.findById('m1', payment.id))!.status).toBe(
      'authorized',
    );
  });

  it('answers 404 for another merchant’s payment', async () => {
    const { payments, provider, payment } = await setup();
    const error = await errorOf(
      new CancelPayment(payments, provider).execute('m2', payment.id),
    );
    expect(error).toMatchObject({ code: 'RESOURCE_NOT_FOUND' });
    expect(provider.void).not.toHaveBeenCalled();
  });
});

describe('ListPaymentEvents', () => {
  it('lists oldest first with a cursor, and 404 for another merchant', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockResolvedValue(AUTHORIZED);
    await new ConfirmPayment(payments, provider).execute(
      'm1',
      payment.id,
      'pm_test_success',
    );
    await new CapturePayment(payments, provider).execute('m1', payment.id);
    const list = new ListPaymentEvents(payments);

    const first = await list.execute('m1', payment.id, null, 2);
    expect(first.data.map((e) => e.type)).toEqual(['created', 'authorized']);
    expect(first.nextCursor).not.toBeNull();
    const second = await list.execute('m1', payment.id, first.data[1]!.id, 2);
    expect(second.data.map((e) => e.type)).toEqual(['captured']);
    expect(second.nextCursor).toBeNull();

    expect(
      await errorOf(list.execute('m2', payment.id, null, 2)),
    ).toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
    });
  });
});

describe('reconciling with the provider (decision 045)', () => {
  async function authorized() {
    const ctx = await setup();
    ctx.provider.authorize.mockResolvedValue(AUTHORIZED);
    await new ConfirmPayment(ctx.payments, ctx.provider).execute(
      'm1',
      ctx.payment.id,
      'pm_test_success',
    );
    return ctx;
  }

  it('a cancel refused because the provider already captured makes the payment captured and answers 409', async () => {
    const { payments, provider, payment } = await authorized();
    provider.void.mockRejectedValueOnce(
      new ProviderRejectedError('authorization already captured', 'captured'),
    );
    const error = await errorOf(
      new CancelPayment(payments, provider).execute('m1', payment.id),
    );
    expect(error).toMatchObject({
      code: 'PAYMENT_INVALID_TRANSITION',
      params: { currentStatus: 'captured', action: 'cancel' },
    });
    expect((await payments.findById('m1', payment.id))!.status).toBe(
      'captured',
    );
    expect(payments.events.map((e) => e.type)).toEqual([
      'created',
      'authorized',
      'captured',
    ]);
  });

  it('a capture refused because the provider already voided makes the payment canceled', async () => {
    const { payments, provider, payment } = await authorized();
    provider.capture.mockRejectedValueOnce(
      new ProviderRejectedError('authorization already voided', 'voided'),
    );
    const error = await errorOf(
      new CapturePayment(payments, provider).execute('m1', payment.id),
    );
    expect(error).toMatchObject({
      params: { currentStatus: 'canceled', action: 'capture' },
    });
    expect((await payments.findById('m1', payment.id))!.status).toBe(
      'canceled',
    );
  });

  it('a confirm refused because the provider already voided makes the payment canceled', async () => {
    const { payments, provider, payment } = await setup();
    provider.authorize.mockRejectedValueOnce(
      new ProviderRejectedError('payment already voided', 'voided'),
    );
    const error = await errorOf(
      new ConfirmPayment(payments, provider).execute(
        'm1',
        payment.id,
        'pm_test_success',
      ),
    );
    expect(error).toMatchObject({
      params: { currentStatus: 'canceled', action: 'confirm' },
    });
    expect((await payments.findById('m1', payment.id))!.status).toBe(
      'canceled',
    );
  });

  it('keeps a refusal that cannot be reconciled as an unexpected error', async () => {
    const { payments, provider, payment } = await setup();
    provider.void.mockRejectedValueOnce(
      new ProviderRejectedError('authorization already captured', 'captured'),
    );
    // pending cannot become captured: the systems really drifted.
    await expect(
      new CancelPayment(payments, provider).execute('m1', payment.id),
    ).rejects.toBeInstanceOf(ProviderRejectedError);
    expect((await payments.findById('m1', payment.id))!.status).toBe('pending');
  });
});
