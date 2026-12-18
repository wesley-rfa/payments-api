import { Module } from '@nestjs/common';
import { FakeProviderModule } from '../fake-provider/fake-provider.module.js';
import { ConfirmPayment } from './application/confirm-payment.js';
import { CreatePayment } from './application/create-payment.js';
import { CreateRefund } from './application/create-refund.js';
import { FinishRefund } from './application/finish-refund.js';
import { ListRefunds } from './application/list-refunds.js';
import { RefundWorker } from './application/refund-worker.js';
import { CancelPayment, CapturePayment } from './application/settle-payment.js';
import { GetPayment } from './application/get-payment.js';
import { ListPaymentEvents } from './application/list-payment-events.js';
import { ListPayments } from './application/list-payments.js';
import {
  PaymentProvider,
  PaymentRepository,
  RefundRepository,
} from './domain/ports.js';
import { PaymentsController } from './http/payments.controller.js';
import { RefundsController } from './http/refunds.controller.js';
import { PrismaPaymentRepository } from './infrastructure/prisma-payment.repository.js';
import { PrismaRefundRepository } from './infrastructure/prisma-refund.repository.js';
import { ProviderClient } from './infrastructure/provider-client.js';

@Module({
  imports: [FakeProviderModule],
  controllers: [PaymentsController, RefundsController],
  providers: [
    CreatePayment,
    GetPayment,
    ListPayments,
    ConfirmPayment,
    CapturePayment,
    CancelPayment,
    ListPaymentEvents,
    CreateRefund,
    FinishRefund,
    RefundWorker,
    ListRefunds,
    { provide: PaymentRepository, useClass: PrismaPaymentRepository },
    { provide: PaymentProvider, useClass: ProviderClient },
    { provide: RefundRepository, useClass: PrismaRefundRepository },
  ],
})
export class PaymentsModule {}
