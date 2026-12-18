import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentMerchant } from '../../../shared/auth/decorators.js';
import type { MerchantPrincipal } from '../../../shared/auth/principal.js';
import {
  Idempotent,
  IdempotencyKeyHeader,
} from '../../../shared/idempotency/idempotent.decorator.js';
import {
  type Page,
  type PageQuery,
  pageQuerySchema,
} from '../../../shared/pagination/cursor.js';
import { ConfirmPayment } from '../application/confirm-payment.js';
import { CreatePayment } from '../application/create-payment.js';
import {
  CancelPayment,
  CapturePayment,
} from '../application/settle-payment.js';
import { GetPayment } from '../application/get-payment.js';
import { ListPayments } from '../application/list-payments.js';
import {
  type ConfirmPaymentBody,
  confirmPaymentSchema,
  type CreatePaymentBody,
  createPaymentSchema,
  paymentIdSchema,
} from './schemas.js';
import { type PaymentView, toPaymentView } from './views.js';

/** The authenticated merchant's payments. */
@Controller({ path: 'payments', version: '1' })
export class PaymentsController {
  constructor(
    private readonly createPayment: CreatePayment,
    private readonly getPayment: GetPayment,
    private readonly listPayments: ListPayments,
    private readonly confirmPayment: ConfirmPayment,
    private readonly capturePayment: CapturePayment,
    private readonly cancelPayment: CancelPayment,
  ) {}

  @Post()
  @HttpCode(201)
  @Idempotent({ required: true })
  async create(
    @CurrentMerchant() caller: MerchantPrincipal,
    @IdempotencyKeyHeader() idempotencyKey: string | undefined,
    @Body({ schema: createPaymentSchema }) body: CreatePaymentBody,
  ): Promise<PaymentView> {
    if (idempotencyKey === undefined) {
      // @Idempotent({ required: true }) rejects requests without the header.
      throw new Error('Idempotency key missing on payment creation');
    }
    const payment = await this.createPayment.execute(
      caller.merchantId,
      idempotencyKey,
      body,
    );
    return toPaymentView(payment);
  }

  @Get()
  async list(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<Page<PaymentView>> {
    const page = await this.listPayments.execute(
      caller.merchantId,
      query.cursor ?? null,
      query.limit,
    );
    return { data: page.data.map(toPaymentView), nextCursor: page.nextCursor };
  }

  @Get(':id')
  async get(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: paymentIdSchema }) id: string,
  ): Promise<PaymentView> {
    return toPaymentView(await this.getPayment.execute(caller.merchantId, id));
  }

  /** Optional idempotency key: the state machine already stops a second confirm. */
  @Post(':id/confirm')
  @HttpCode(200)
  @Idempotent()
  async confirm(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: paymentIdSchema }) id: string,
    @Body({ schema: confirmPaymentSchema }) body: ConfirmPaymentBody,
  ): Promise<PaymentView> {
    return toPaymentView(
      await this.confirmPayment.execute(
        caller.merchantId,
        id,
        body.paymentMethod,
      ),
    );
  }

  @Post(':id/capture')
  @HttpCode(200)
  @Idempotent()
  async capture(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: paymentIdSchema }) id: string,
  ): Promise<PaymentView> {
    return toPaymentView(
      await this.capturePayment.execute(caller.merchantId, id),
    );
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Idempotent()
  async cancel(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: paymentIdSchema }) id: string,
  ): Promise<PaymentView> {
    return toPaymentView(
      await this.cancelPayment.execute(caller.merchantId, id),
    );
  }
}
