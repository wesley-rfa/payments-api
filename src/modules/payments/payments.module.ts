import { Module } from '@nestjs/common';
import { CreatePayment } from './application/create-payment.js';
import { GetPayment } from './application/get-payment.js';
import { ListPayments } from './application/list-payments.js';
import { PaymentRepository } from './domain/ports.js';
import { PaymentsController } from './http/payments.controller.js';
import { PrismaPaymentRepository } from './infrastructure/prisma-payment.repository.js';

@Module({
  controllers: [PaymentsController],
  providers: [
    CreatePayment,
    GetPayment,
    ListPayments,
    { provide: PaymentRepository, useClass: PrismaPaymentRepository },
  ],
})
export class PaymentsModule {}
