import { z } from 'zod';
import { TEST_PAYMENT_METHODS } from '../../fake-provider/test-tokens.js';
import { CURRENCIES, MAX_AMOUNT, MIN_AMOUNT } from '../domain/money.js';
import { REFUND_REASONS } from '../domain/refund.js';

export const MAX_DESCRIPTION_LENGTH = 255;
export const MAX_METADATA_KEYS = 20;
export const MAX_METADATA_KEY_LENGTH = 40;
export const MAX_METADATA_VALUE_LENGTH = 500;

/**
 * No control characters (U+0000–U+001F, U+007F): PostgreSQL cannot store
 * U+0000 in text or JSONB, and the others have no place in these fields.
 */
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const NO_CONTROL_CHARACTERS = /^[^\u0000-\u001F\u007F]*$/;

/**
 * Also rejects lone UTF-16 surrogates (`"\ud800"` in JSON): PostgreSQL refuses
 * them in JSONB and replaces them in TEXT, so they would end in a 500 or in a
 * stored value that differs from the request.
 */
const text = (min: number, max: number) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(NO_CONTROL_CHARACTERS)
    .refine((value) => value.isWellFormed());

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const metadataSchema = z
  // A "__proto__" key would be silently dropped by the record parser: reject it.
  .custom<unknown>(
    (value) => !(isObject(value) && Object.hasOwn(value, '__proto__')),
  )
  .pipe(
    z
      .record(
        text(1, MAX_METADATA_KEY_LENGTH),
        text(0, MAX_METADATA_VALUE_LENGTH),
      )
      .refine((value) => Object.keys(value).length <= MAX_METADATA_KEYS),
  );

/** Body of `POST /v1/payments` (data-model.md Payment). */
export const createPaymentSchema = z.strictObject({
  amount: z.int().min(MIN_AMOUNT).max(MAX_AMOUNT),
  currency: z.enum(CURRENCIES),
  description: text(0, MAX_DESCRIPTION_LENGTH).optional(),
  metadata: metadataSchema.optional(),
});

export type CreatePaymentBody = z.infer<typeof createPaymentSchema>;

export const paymentIdSchema = z.uuid();

/**
 * Only test tokens are accepted: never card numbers or other card data
 * (constitution, no real card data).
 */
export const confirmPaymentSchema = z.strictObject({
  paymentMethod: z.enum(TEST_PAYMENT_METHODS),
});

export type ConfirmPaymentBody = z.infer<typeof confirmPaymentSchema>;

/**
 * Body of `POST /v1/payments/:id/refunds` (feature 006). Optional: no body, or
 * no amount, refunds everything still refundable.
 */
export const createRefundSchema = z
  .strictObject({
    amount: z.int().min(MIN_AMOUNT).max(MAX_AMOUNT).optional(),
    reason: z.enum(REFUND_REASONS).optional(),
  })
  .optional()
  .transform((body) => body ?? {});

export type CreateRefundBody = z.infer<typeof createRefundSchema>;

export const refundIdSchema = z.uuid();
