import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { Payment } from '../domain/payment.js';
import {
  assertCanTransition,
  InvalidTransitionError,
  transition,
} from '../domain/payment-state-machine.js';
import { PaymentProvider, PaymentRepository } from '../domain/ports.js';
import {
  callProvider,
  toProviderPayment,
  toTransitionError,
} from './transition-errors.js';

type SettleAction = 'capture' | 'cancel';

/** Capture and cancel share one flow: lock, check, call the provider, apply. */
abstract class SettlePayment {
  protected abstract readonly action: SettleAction;

  constructor(
    private readonly payments: PaymentRepository,
    protected readonly provider: PaymentProvider,
  ) {}

  protected abstract callProvider(payment: Payment): Promise<void>;

  async execute(merchantId: string, id: string): Promise<Payment> {
    try {
      const result = await this.payments.withLocked(
        merchantId,
        id,
        async (locked) => {
          if (!locked) throw new AppException('RESOURCE_NOT_FOUND');
          const { payment } = locked;
          assertCanTransition(payment.status, this.action);
          const called = await callProvider(locked, () =>
            this.callProvider(payment),
          );
          if (!called.done) return called;
          return {
            done: true as const,
            value: await locked.apply(
              transition(payment, { action: this.action }, new Date()),
            ),
          };
        },
      );
      if (!result.done) {
        // The provider had already finished the payment another way.
        throw new InvalidTransitionError(result.reconciled.status, this.action);
      }
      return result.value;
    } catch (error) {
      throw toTransitionError(error);
    }
  }
}

/** Captures the full authorized amount (FR-007; partial capture: open question 12). */
@Injectable()
export class CapturePayment extends SettlePayment {
  protected readonly action = 'capture';

  constructor(payments: PaymentRepository, provider: PaymentProvider) {
    super(payments, provider);
  }

  protected callProvider(payment: Payment): Promise<void> {
    return this.provider.capture(toProviderPayment(payment));
  }
}

/**
 * Cancels a pending or authorized payment (FR-008). Always voids at the
 * provider, even from `pending`: an authorization whose answer timed out may
 * exist there, and the void releases it (or does nothing if there is none).
 */
@Injectable()
export class CancelPayment extends SettlePayment {
  protected readonly action = 'cancel';

  constructor(payments: PaymentRepository, provider: PaymentProvider) {
    super(payments, provider);
  }

  protected callProvider(payment: Payment): Promise<void> {
    return this.provider.void(toProviderPayment(payment));
  }
}
