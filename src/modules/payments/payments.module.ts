import { Module } from '@nestjs/common';
import { FakeProviderModule } from '../fake-provider/fake-provider.module.js';
import { ConfirmPayment } from './application/confirm-payment.js';
import { CreatePayment } from './application/create-payment.js';
import { GetPayment } from './application/get-payment.js';
import { ListPayments } from './application/list-payments.js';
import { PaymentProvider, PaymentRepository } from './domain/ports.js';
import { PaymentsController } from './http/payments.controller.js';
import { PrismaPaymentRepository } from './infrastructure/prisma-payment.repository.js';
import { ProviderClient } from './infrastructure/provider-client.js';

@Module({
  imports: [FakeProviderModule],
  controllers: [PaymentsController],
  providers: [
    CreatePayment,
    GetPayment,
    ListPayments,
    ConfirmPayment,
    { provide: PaymentRepository, useClass: PrismaPaymentRepository },
    { provide: PaymentProvider, useClass: ProviderClient },
  ],
})
export class PaymentsModule {}
