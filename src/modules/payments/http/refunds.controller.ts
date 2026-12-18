import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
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
import { CreateRefund } from '../application/create-refund.js';
import { ListRefunds } from '../application/list-refunds.js';
import {
  type CreateRefundBody,
  createRefundSchema,
  paymentIdSchema,
  refundIdSchema,
} from './schemas.js';
import { type RefundView, toRefundView } from './views.js';

/** Refunds of the authenticated merchant's payments (feature 006). */
@Controller({ version: '1' })
export class RefundsController {
  constructor(
    private readonly createRefund: CreateRefund,
    private readonly listRefunds: ListRefunds,
  ) {}

  /**
   * 201 when the provider answered (succeeded or failed), 202 while the
   * answer is unknown and the refund is finished in the background.
   */
  @Post('payments/:id/refunds')
  @HttpCode(201)
  @Idempotent({ required: true })
  async create(
    @CurrentMerchant() caller: MerchantPrincipal,
    @IdempotencyKeyHeader() idempotencyKey: string | undefined,
    @Param('id', { schema: paymentIdSchema }) paymentId: string,
    @Body({ schema: createRefundSchema }) body: CreateRefundBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RefundView> {
    if (idempotencyKey === undefined) {
      // @Idempotent({ required: true }) rejects requests without the header.
      throw new Error('Idempotency key missing on refund creation');
    }
    const { refund, finished } = await this.createRefund.execute(
      caller.merchantId,
      paymentId,
      idempotencyKey,
      body,
    );
    res.status(finished ? 201 : 202);
    return toRefundView(refund);
  }

  /** The payment's refunds, newest first. */
  @Get('payments/:id/refunds')
  async list(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: paymentIdSchema }) paymentId: string,
    @Query({ schema: pageQuerySchema }) query: PageQuery,
  ): Promise<Page<RefundView>> {
    const page = await this.listRefunds.forPayment(
      caller.merchantId,
      paymentId,
      query.cursor ?? null,
      query.limit,
    );
    return { data: page.data.map(toRefundView), nextCursor: page.nextCursor };
  }

  @Get('refunds/:id')
  async get(
    @CurrentMerchant() caller: MerchantPrincipal,
    @Param('id', { schema: refundIdSchema }) id: string,
  ): Promise<RefundView> {
    return toRefundView(await this.listRefunds.get(caller.merchantId, id));
  }
}
