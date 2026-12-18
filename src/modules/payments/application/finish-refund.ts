import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../../../config/app-config.service.js';
import {
  providerBudgetMs,
  TRANSITION_LOCK_TIMEOUT_MS,
} from '../../../config/env.schema.js';
import {
  PaymentProvider,
  ProviderRejectedError,
  ProviderUnavailableError,
  type RefundFinish,
  type RefundLease,
  RefundRepository,
} from '../domain/ports.js';
import {
  type Refund,
  type RefundAttemptOutcome,
  type RefundRetrySchedule,
  resolveAttempt,
} from '../domain/refund.js';

/** Slack for the finish transaction and clock differences. */
const LEASE_MARGIN_MS = 15_000;

/**
 * One provider attempt of a pending refund and its recording, shared by the
 * request and the background worker (feature 006, research R1 and R5).
 */
@Injectable()
export class FinishRefund {
  private readonly logger = new Logger(FinishRefund.name);

  constructor(
    private readonly refunds: RefundRepository,
    private readonly provider: PaymentProvider,
    private readonly config: AppConfigService,
  ) {}

  /** How long the worker holds a refund: one provider call and its retries. */
  workerLeaseMs(): number {
    return (
      providerBudgetMs(
        this.config.get('PROVIDER_TIMEOUT_MS'),
        this.config.get('PROVIDER_MAX_RETRIES'),
      ) + LEASE_MARGIN_MS
    );
  }

  /** A request also waits for the payment lock when it finishes. */
  requestLeaseMs(): number {
    return this.workerLeaseMs() + TRANSITION_LOCK_TIMEOUT_MS;
  }

  schedule(): RefundRetrySchedule {
    return {
      maxAttempts: this.config.get('REFUND_MAX_ATTEMPTS'),
      baseMs: this.config.get('REFUND_RETRY_BASE_MS'),
      maxMs: this.config.get('REFUND_RETRY_MAX_MS'),
    };
  }

  /** Calls the provider once (with its own short retries) and records the end. */
  async execute(lease: RefundLease): Promise<Refund> {
    const { refund } = lease;
    const outcome = await this.call(refund);
    return this.refunds.finish(lease, this.toFinish(refund, outcome));
  }

  private async call(
    refund: Refund,
  ): Promise<RefundAttemptOutcome | 'rejected'> {
    try {
      const result = await this.provider.refund(
        {
          id: refund.paymentId,
          amount: refund.amount,
          currency: refund.currency,
        },
        { id: refund.id, amount: refund.amount },
      );
      return result.outcome === 'succeeded'
        ? { kind: 'succeeded', providerReference: result.reference }
        : { kind: 'declined' };
    } catch (error) {
      if (error instanceof ProviderUnavailableError) {
        return { kind: 'unknown', reason: error.reason };
      }
      if (error instanceof ProviderRejectedError) {
        // Nothing moved at the provider, so failing is safe; but the two
        // systems disagree about this payment (research R4).
        this.logger.error({
          msg: 'Provider rejected a refund',
          refundId: refund.id,
          paymentId: refund.paymentId,
          reason: error.reason,
        });
        return 'rejected';
      }
      throw error;
    }
  }

  private toFinish(
    refund: Refund,
    outcome: RefundAttemptOutcome | 'rejected',
  ): RefundFinish {
    if (outcome === 'rejected') {
      return {
        kind: 'fail',
        failureCode: 'refund_declined',
        lastError: 'rejected',
      };
    }
    const resolution = resolveAttempt(
      outcome,
      refund.attempts + 1,
      this.schedule(),
      refund.lastError === 'timeout',
    );
    switch (resolution.kind) {
      case 'succeed':
        return {
          kind: 'succeed',
          providerReference: resolution.providerReference,
        };
      case 'fail':
        return {
          kind: 'fail',
          failureCode: resolution.failureCode,
          // A decline keeps an earlier unknown outcome, for diagnosis.
          lastError:
            resolution.failureCode === 'provider_unavailable'
              ? 'unavailable'
              : refund.lastError,
        };
      case 'retry':
        if (resolution.needsAttention) {
          // The provider may have refunded: keep asking, never give up (FR-009).
          this.logger.warn({
            msg: 'Refund still unknown after the last attempt',
            refundId: refund.id,
            attempts: refund.attempts + 1,
          });
        }
        return {
          kind: 'retry',
          delayMs: resolution.delayMs,
          lastError: resolution.lastError,
        };
    }
  }
}
