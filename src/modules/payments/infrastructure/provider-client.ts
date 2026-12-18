import { Injectable, Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppConfigService } from '../../../config/app-config.service.js';
import { providerBackoffMs } from '../../../config/env.schema.js';
import {
  FakeProviderRejectedError,
  FakeProviderUnavailableError,
} from '../../fake-provider/fake-provider.errors.js';
import { FakeProviderService } from '../../fake-provider/fake-provider.service.js';
import type { FailureCode } from '../domain/payment.js';
import {
  type AuthorizeResult,
  PaymentProvider,
  type ProviderPayment,
  type ProviderRefund,
  ProviderRejectedError,
  type RefundResult,
  ProviderUnavailableError,
} from '../domain/ports.js';

type Operation = 'authorize' | 'capture' | 'void' | 'refund';

class TimeLimitExceeded extends Error {}

/**
 * Rejects when `promise` takes longer than `ms`. A late result or error of the
 * abandoned call is swallowed, so it never becomes an unhandled rejection.
 */
async function withTimeLimit<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeLimitExceeded()), ms);
  });
  promise.catch(() => undefined);
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The payments module's client for the provider (research R5): a time limit
 * per call, retries of "unavailable" answers only, never of timeouts (their
 * outcome is unknown; the next request learns it through the provider's
 * idempotency), and one idempotency key per payment and operation.
 */
@Injectable()
export class ProviderClient extends PaymentProvider {
  private readonly logger = new Logger(ProviderClient.name);

  /** Replaceable in unit tests. */
  wait: (ms: number) => Promise<void> = (ms) => sleep(ms);

  constructor(
    private readonly provider: FakeProviderService,
    private readonly config: AppConfigService,
  ) {
    super();
  }

  async authorize(
    payment: ProviderPayment,
    paymentMethod: string,
  ): Promise<AuthorizeResult> {
    const answer = await this.call('authorize', payment, (request) =>
      this.provider.authorize(request, paymentMethod),
    );
    return answer.outcome === 'succeeded'
      ? {
          outcome: 'succeeded',
          reference: answer.reference,
          paymentMethod: answer.paymentMethod,
        }
      : {
          outcome: 'declined',
          declineCode: answer.declineCode as FailureCode,
          reference: answer.reference,
          paymentMethod: answer.paymentMethod,
        };
  }

  async capture(payment: ProviderPayment): Promise<void> {
    await this.call('capture', payment, (request) =>
      this.provider.capture(request),
    );
  }

  async void(payment: ProviderPayment): Promise<void> {
    await this.call('void', payment, (request) => this.provider.void(request));
  }

  async refund(
    payment: ProviderPayment,
    refund: ProviderRefund,
  ): Promise<RefundResult> {
    const answer = await this.call(
      'refund',
      { ...payment, amount: refund.amount },
      (request) => this.provider.refund(request),
      { idempotencyKey: `${refund.id}:refund`, refundId: refund.id },
    );
    return { outcome: answer.outcome, reference: answer.reference };
  }

  private async call<T>(
    operation: Operation,
    payment: ProviderPayment,
    send: (request: {
      idempotencyKey: string;
      paymentReference: string;
      amount: number;
      currency: string;
    }) => Promise<T>,
    options: { idempotencyKey?: string; refundId?: string } = {},
  ): Promise<T> {
    const request = {
      idempotencyKey: options.idempotencyKey ?? `${payment.id}:${operation}`,
      paymentReference: payment.id,
      amount: payment.amount,
      currency: payment.currency,
    };
    const timeoutMs = this.config.get('PROVIDER_TIMEOUT_MS');
    const maxRetries = this.config.get('PROVIDER_MAX_RETRIES');
    const log = {
      paymentId: payment.id,
      operation,
      ...(options.refundId ? { refundId: options.refundId } : {}),
    };

    for (let attempt = 1; ; attempt += 1) {
      try {
        const result = await withTimeLimit(send(request), timeoutMs);
        this.logger.log({ msg: 'Provider answered', ...log, attempt });
        return result;
      } catch (error) {
        if (error instanceof FakeProviderRejectedError) {
          this.logger.warn({
            msg: 'Provider rejected',
            ...log,
            reason: error.reason,
            settled: error.settled,
          });
          throw new ProviderRejectedError(error.reason, error.settled);
        }
        if (error instanceof TimeLimitExceeded) {
          this.logger.warn({
            msg: 'Provider timed out',
            ...log,
            attempt,
            timeoutMs,
          });
          throw new ProviderUnavailableError('timeout');
        }
        if (!(error instanceof FakeProviderUnavailableError)) {
          // Any other failure: the outcome is unknown, like a timeout. Do not
          // retry; the next request asks again with the same key.
          this.logger.error({
            msg: 'Provider call failed',
            ...log,
            attempt,
            err: error,
          });
          throw new ProviderUnavailableError('timeout');
        }
        if (attempt > maxRetries) {
          this.logger.warn({
            msg: 'Provider unavailable',
            ...log,
            attempts: attempt,
          });
          throw new ProviderUnavailableError('unavailable');
        }
        await this.wait(providerBackoffMs(attempt));
      }
    }
  }
}
