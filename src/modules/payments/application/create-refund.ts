import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception.js';
import { RefundRepository } from '../domain/ports.js';
import {
  type Refund,
  RefundExceedsRefundableError,
  type RefundRequest,
} from '../domain/refund.js';
import { FinishRefund } from './finish-refund.js';
import { toTransitionError } from './transition-errors.js';

export interface CreatedRefund {
  refund: Refund;
  /** False while the refund is pending: the answer is then 202. */
  finished: boolean;
}

/** Refunds all or part of a captured payment: reserve, call, finish (research R1). */
@Injectable()
export class CreateRefund {
  private readonly logger = new Logger(CreateRefund.name);

  constructor(
    private readonly refunds: RefundRepository,
    private readonly finishRefund: FinishRefund,
  ) {}

  async execute(
    merchantId: string,
    paymentId: string,
    idempotencyKey: string,
    request: RefundRequest,
  ): Promise<CreatedRefund> {
    const reservation = await this.reserve(
      merchantId,
      paymentId,
      idempotencyKey,
      request,
    );
    switch (reservation.kind) {
      case 'payment_not_found':
        throw new AppException('RESOURCE_NOT_FOUND');
      case 'key_mismatch':
        throw new AppException('IDEMPOTENCY_KEY_MISMATCH');
      case 'existing':
        return answer(reservation.refund);
    }
    const { refund, leaseToken } = reservation;
    try {
      return answer(await this.finishRefund.execute({ refund, leaseToken }));
    } catch (error) {
      // The amount is reserved and may already be refunded: an error here
      // would invite a second refund. The worker finishes it after the lease.
      this.logger.error({
        msg: 'Refund left pending after its request',
        refundId: refund.id,
        paymentId,
        err: error,
      });
      return { refund, finished: false };
    }
  }

  private async reserve(
    merchantId: string,
    paymentId: string,
    idempotencyKey: string,
    request: RefundRequest,
  ) {
    try {
      return await this.refunds.reserve(
        merchantId,
        paymentId,
        idempotencyKey,
        request,
        this.finishRefund.requestLeaseMs(),
      );
    } catch (error) {
      if (error instanceof RefundExceedsRefundableError) {
        const refundableAmount = error.refundableAmount;
        throw new AppException(
          'REFUND_EXCEEDS_REFUNDABLE',
          { refundableAmount },
          { cause: error, details: { refundableAmount } },
        );
      }
      throw toTransitionError(error);
    }
  }
}

const answer = (refund: Refund): CreatedRefund => ({
  refund,
  finished: refund.status !== 'pending',
});
