import type { AppConfigService } from '../../../config/app-config.service.js';
import {
  FakeProviderRejectedError,
  FakeProviderUnavailableError,
} from '../../fake-provider/fake-provider.errors.js';
import type { FakeProviderService } from '../../fake-provider/fake-provider.service.js';
import {
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../domain/ports.js';
import { ProviderClient } from './provider-client.js';

const PAYMENT = { id: 'pay-1', amount: 1050, currency: 'BRL' };
const AUTHORIZED = {
  outcome: 'succeeded' as const,
  declineCode: null,
  reference: 'op-1',
  paymentMethod: 'pm_test_success',
};

function setup(timeoutMs = 50, maxRetries = 2) {
  const fake = {
    authorize: vi.fn(),
    capture: vi.fn(),
    void: vi.fn(),
    refund: vi.fn(),
  };
  const config = {
    get: (key: string) =>
      ({ PROVIDER_TIMEOUT_MS: timeoutMs, PROVIDER_MAX_RETRIES: maxRetries })[
        key
      ],
  } as unknown as AppConfigService;
  const client = new ProviderClient(
    fake as unknown as FakeProviderService,
    config,
  );
  const waits: number[] = [];
  client.wait = (ms) => {
    waits.push(ms);
    return Promise.resolve();
  };
  return { fake, client, waits };
}

describe('ProviderClient', () => {
  it('authorizes with one key per payment and operation', async () => {
    const { fake, client } = setup();
    fake.authorize.mockResolvedValue(AUTHORIZED);
    await expect(client.authorize(PAYMENT, 'pm_test_success')).resolves.toEqual(
      {
        outcome: 'succeeded',
        reference: 'op-1',
        paymentMethod: 'pm_test_success',
      },
    );
    expect(fake.authorize).toHaveBeenCalledWith(
      {
        idempotencyKey: 'pay-1:authorize',
        paymentReference: 'pay-1',
        amount: 1050,
        currency: 'BRL',
      },
      'pm_test_success',
    );
  });

  it('passes a decline through with its code', async () => {
    const { fake, client } = setup();
    fake.authorize.mockResolvedValue({
      ...AUTHORIZED,
      outcome: 'declined',
      declineCode: 'card_declined',
      paymentMethod: 'pm_test_declined',
    });
    await expect(
      client.authorize(PAYMENT, 'pm_test_declined'),
    ).resolves.toEqual({
      outcome: 'declined',
      declineCode: 'card_declined',
      reference: 'op-1',
      paymentMethod: 'pm_test_declined',
    });
  });

  it('retries an unavailable provider with backoff and succeeds', async () => {
    const { fake, client, waits } = setup();
    fake.capture
      .mockRejectedValueOnce(new FakeProviderUnavailableError())
      .mockResolvedValueOnce({ reference: 'op-2' });
    await expect(client.capture(PAYMENT)).resolves.toBeUndefined();
    expect(fake.capture).toHaveBeenCalledTimes(2);
    expect(fake.capture.mock.calls[0]![0]).toMatchObject({
      idempotencyKey: 'pay-1:capture',
    });
    expect(waits).toEqual([100]);
  });

  it('gives up after retries + 1 unavailable attempts', async () => {
    const { fake, client, waits } = setup(50, 2);
    fake.void.mockRejectedValue(new FakeProviderUnavailableError());
    const error = await client.void(PAYMENT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error).toMatchObject({ reason: 'unavailable' });
    expect(fake.void).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([100, 200]);
  });

  it('does not retry a timeout', async () => {
    const { fake, client, waits } = setup(20);
    let late!: (value: unknown) => void;
    fake.authorize.mockReturnValue(new Promise((resolve) => (late = resolve)));
    const error = await client
      .authorize(PAYMENT, 'pm_test_timeout')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error).toMatchObject({ reason: 'timeout' });
    expect(fake.authorize).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
    late(AUTHORIZED);
  });

  it('swallows a late failure of an abandoned call', async () => {
    const { fake, client } = setup(20);
    let fail!: (error: unknown) => void;
    fake.capture.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await expect(client.capture(PAYMENT)).rejects.toBeInstanceOf(
      ProviderUnavailableError,
    );
    fail(new Error('late'));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

  it('turns a refusal into ProviderRejectedError without retrying', async () => {
    const { fake, client } = setup();
    fake.capture.mockRejectedValue(
      new FakeProviderRejectedError('already voided'),
    );
    await expect(client.capture(PAYMENT)).rejects.toEqual(
      new ProviderRejectedError('already voided'),
    );
    expect(fake.capture).toHaveBeenCalledTimes(1);
  });

  it('treats any other failure as an unknown outcome, without retrying', async () => {
    const { fake, client } = setup();
    fake.void.mockRejectedValue(new Error('db down'));
    const error = await client.void(PAYMENT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderUnavailableError);
    expect(error).toMatchObject({ reason: 'timeout' });
    expect(fake.void).toHaveBeenCalledTimes(1);
  });

  it('passes the settled marker of a refusal through', async () => {
    const { fake, client } = setup();
    fake.void.mockRejectedValue(
      new FakeProviderRejectedError(
        'authorization already captured',
        'captured',
      ),
    );
    await expect(client.void(PAYMENT)).rejects.toMatchObject({
      reason: 'authorization already captured',
      settledAs: 'captured',
    });
  });

  describe('refund (feature 006)', () => {
    const REFUND = { id: 'ref-1', amount: 400 };

    it('refunds with the refund id as key and the refund amount', async () => {
      const { fake, client } = setup();
      fake.refund.mockResolvedValue({
        outcome: 'succeeded',
        reference: 'op-9',
      });
      await expect(client.refund(PAYMENT, REFUND)).resolves.toEqual({
        outcome: 'succeeded',
        reference: 'op-9',
      });
      expect(fake.refund).toHaveBeenCalledWith({
        idempotencyKey: 'ref-1:refund',
        paymentReference: 'pay-1',
        amount: 400,
        currency: 'BRL',
      });
    });

    it('passes a decline through', async () => {
      const { fake, client } = setup();
      fake.refund.mockResolvedValue({ outcome: 'declined', reference: 'op-9' });
      await expect(client.refund(PAYMENT, REFUND)).resolves.toEqual({
        outcome: 'declined',
        reference: 'op-9',
      });
    });

    it('retries unavailable answers only, then gives up as unavailable', async () => {
      const { fake, client, waits } = setup();
      fake.refund.mockRejectedValue(new FakeProviderUnavailableError());
      await expect(client.refund(PAYMENT, REFUND)).rejects.toEqual(
        new ProviderUnavailableError('unavailable'),
      );
      expect(fake.refund).toHaveBeenCalledTimes(3);
      expect(waits).toHaveLength(2);
    });

    it('reports a timeout without retrying', async () => {
      const { fake, client } = setup(10);
      fake.refund.mockReturnValue(new Promise(() => undefined));
      await expect(client.refund(PAYMENT, REFUND)).rejects.toEqual(
        new ProviderUnavailableError('timeout'),
      );
      expect(fake.refund).toHaveBeenCalledTimes(1);
    });

    it('turns a refusal into ProviderRejectedError', async () => {
      const { fake, client } = setup();
      fake.refund.mockRejectedValue(
        new FakeProviderRejectedError('refund exceeds the captured amount'),
      );
      await expect(client.refund(PAYMENT, REFUND)).rejects.toBeInstanceOf(
        ProviderRejectedError,
      );
    });
  });
});
