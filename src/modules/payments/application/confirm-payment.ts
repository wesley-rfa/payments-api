import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { Payment } from '../domain/payment.js';
import {
  assertCanTransition,
  transition,
  type TransitionOutcome,
} from '../domain/payment-state-machine.js';
import { PaymentProvider, PaymentRepository } from '../domain/ports.js';
import { toProviderPayment, toTransitionError } from './transition-errors.js';

/**
 * Asks the provider to authorize a pending payment (FR-003). The row lock is
 * held during the call, so two confirmations never both reach the provider.
 */
@Injectable()
export class ConfirmPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly provider: PaymentProvider,
  ) {}

  async execute(
    merchantId: string,
    id: string,
    paymentMethod: string,
  ): Promise<Payment> {
    try {
      return await this.payments.withLocked(merchantId, id, async (locked) => {
        if (!locked) throw new AppException('RESOURCE_NOT_FOUND');
        const { payment } = locked;
        assertCanTransition(payment.status, 'confirm');
        const answer = await this.provider.authorize(
          toProviderPayment(payment),
          paymentMethod,
        );
        // The provider's recorded method wins: after a timeout, a retry with
        // another token still gets the first attempt's outcome (research R4).
        const outcome: TransitionOutcome =
          answer.outcome === 'succeeded'
            ? {
                action: 'confirm',
                result: 'authorized',
                providerReference: answer.reference,
                paymentMethod: answer.paymentMethod,
              }
            : {
                action: 'confirm',
                result: 'declined',
                failureCode: answer.declineCode,
                paymentMethod: answer.paymentMethod,
              };
        return locked.apply(transition(payment, outcome, new Date()));
      });
    } catch (error) {
      throw toTransitionError(error);
    }
  }
}
