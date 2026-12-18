import { Injectable, Logger } from '@nestjs/common';
import { setTimeout as sleep } from 'node:timers/promises';
import { AppConfigService } from '../../config/app-config.service.js';
import {
  FakeProviderRejectedError,
  FakeProviderUnavailableError,
} from './fake-provider.errors.js';
import {
  FakeProviderStore,
  type Operation,
  type OperationRecord,
} from './fake-provider.store.js';
import {
  behaviorOf,
  type DeclineCode,
  isTestPaymentMethod,
} from './test-tokens.js';

export interface ProviderRequest {
  /** The client's idempotency key for this operation. */
  idempotencyKey: string;
  /** The client's payment id. */
  paymentReference: string;
  amount: number;
  currency: string;
}

export interface AuthorizeAnswer {
  outcome: 'succeeded' | 'declined';
  declineCode: DeclineCode | null;
  /** The provider's id for this authorization. */
  reference: string;
  /** The payment method recorded with the authorization. */
  paymentMethod: string;
}

export interface VoidAnswer {
  reference: string;
  /** False when there was no authorization to release. */
  released: boolean;
}

type FailureMode = 'unavailable' | 'timeout';

/**
 * A simulated payment provider (research R4). It plays an external system:
 * its own table and pool, an idempotency key per operation, and behaviors
 * chosen by test tokens. It never moves money.
 */
@Injectable()
export class FakeProviderService {
  private readonly logger = new Logger(FakeProviderService.name);
  /** Calls per key, for `pm_test_flaky`. Lost on restart, which is harmless. */
  private readonly attempts = new Map<string, number>();
  private readonly failures = new Map<Operation, FailureMode[]>();

  /** Replaceable in unit tests. */
  delay: (ms: number) => Promise<void> = (ms) =>
    sleep(ms, undefined, { ref: false });

  constructor(
    private readonly store: FakeProviderStore,
    private readonly config: AppConfigService,
  ) {}

  /** Test hook: the next `count` calls of `operation` fail in `mode`. */
  failNextCalls(operation: Operation, count: number, mode: FailureMode): void {
    this.failures.set(operation, Array<FailureMode>(count).fill(mode));
  }

  async authorize(
    request: ProviderRequest,
    paymentMethod: string,
  ): Promise<AuthorizeAnswer> {
    const recorded = await this.begin('authorize', request.idempotencyKey);
    if (recorded.record) return this.authorizeAnswer(recorded.record);

    if (!isTestPaymentMethod(paymentMethod)) {
      throw new FakeProviderRejectedError('unknown payment method');
    }
    const behavior = behaviorOf(paymentMethod);
    if (behavior.kind === 'unavailable')
      throw new FakeProviderUnavailableError();
    if (behavior.kind === 'flaky') {
      const calls = (this.attempts.get(request.idempotencyKey) ?? 0) + 1;
      this.attempts.set(request.idempotencyKey, calls);
      if (calls === 1) throw new FakeProviderUnavailableError();
      this.attempts.delete(request.idempotencyKey);
    }

    const declineCode = behavior.kind === 'decline' ? behavior.code : null;
    const { record, inserted } = await this.store.exclusive(
      request.paymentReference,
      async (store) => {
        if (await store.findForPayment(request.paymentReference, 'void')) {
          throw new FakeProviderRejectedError(
            'payment already voided',
            'voided',
          );
        }
        return store.record({
          idempotencyKey: request.idempotencyKey,
          operation: 'authorize',
          paymentReference: request.paymentReference,
          amount: request.amount,
          currency: request.currency,
          paymentMethod,
          outcome: declineCode ? 'declined' : 'succeeded',
          declineCode,
        });
      },
    );
    // pm_test_timeout: the authorization is recorded, but the first answer is
    // late, so the client times out and learns the outcome on its next call.
    if (inserted && (behavior.kind === 'timeout' || recorded.lateAnswer)) {
      await this.lateAnswer();
    }
    return this.authorizeAnswer(record);
  }

  async capture(request: ProviderRequest): Promise<{ reference: string }> {
    const recorded = await this.begin('capture', request.idempotencyKey);
    if (recorded.record) return { reference: recorded.record.id };

    const { record, inserted } = await this.store.exclusive(
      request.paymentReference,
      async (store) => {
        if (await store.findForPayment(request.paymentReference, 'void')) {
          throw new FakeProviderRejectedError(
            'authorization already voided',
            'voided',
          );
        }
        const authorization = await store.findForPayment(
          request.paymentReference,
          'authorize',
        );
        if (authorization?.outcome !== 'succeeded') {
          throw new FakeProviderRejectedError('no successful authorization');
        }
        return store.record({
          idempotencyKey: request.idempotencyKey,
          operation: 'capture',
          paymentReference: request.paymentReference,
          amount: request.amount,
          currency: request.currency,
          paymentMethod: null,
          outcome: 'succeeded',
          declineCode: null,
        });
      },
    );
    if (inserted && recorded.lateAnswer) await this.lateAnswer();
    return { reference: record.id };
  }

  async void(request: ProviderRequest): Promise<VoidAnswer> {
    const recorded = await this.begin('void', request.idempotencyKey);
    if (recorded.record) return this.voidAnswer(recorded.record);

    const { record, inserted } = await this.store.exclusive(
      request.paymentReference,
      async (store) => {
        if (await store.findForPayment(request.paymentReference, 'capture')) {
          throw new FakeProviderRejectedError(
            'authorization already captured',
            'captured',
          );
        }
        return store.record({
          idempotencyKey: request.idempotencyKey,
          operation: 'void',
          paymentReference: request.paymentReference,
          amount: request.amount,
          currency: request.currency,
          paymentMethod: null,
          outcome: 'succeeded',
          declineCode: null,
        });
      },
    );
    if (inserted && recorded.lateAnswer) await this.lateAnswer();
    return this.voidAnswer(record);
  }

  /**
   * Common start of every call: simulated processing time, the recorded
   * answer for a known key, and the test failure switch.
   */
  private async begin(
    operation: Operation,
    idempotencyKey: string,
  ): Promise<{ record: OperationRecord | null; lateAnswer: boolean }> {
    await this.delay(this.config.get('FAKE_PROVIDER_LATENCY_MS'));
    const record = await this.store.findByKey(idempotencyKey);
    if (record) return { record, lateAnswer: false };
    const mode = this.failures.get(operation)?.shift();
    if (mode === 'unavailable') throw new FakeProviderUnavailableError();
    return { record: null, lateAnswer: mode === 'timeout' };
  }

  private async lateAnswer(): Promise<void> {
    const ms = this.config.get('PROVIDER_TIMEOUT_MS') + 500;
    this.logger.debug({ msg: 'Answering late on purpose', delayMs: ms });
    await this.delay(ms);
  }

  private async authorizeAnswer(
    record: OperationRecord,
  ): Promise<AuthorizeAnswer> {
    return Promise.resolve({
      outcome: record.outcome,
      declineCode: record.declineCode as DeclineCode | null,
      reference: record.id,
      paymentMethod: record.paymentMethod ?? '',
    });
  }

  /** A void is "released" only if a successful authorization existed. */
  private async voidAnswer(record: OperationRecord): Promise<VoidAnswer> {
    const authorization = await this.store.findForPayment(
      record.paymentReference,
      'authorize',
    );
    return {
      reference: record.id,
      released: authorization?.outcome === 'succeeded',
    };
  }
}
