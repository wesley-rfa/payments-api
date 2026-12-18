-- Refunds (feature 006). The new enum values cannot be used in this same
-- transaction (Postgres rule, as in feature 003), so the CHECKs that mention
-- them live in the next migration, refund_checks.

-- AlterEnum
ALTER TYPE "payment_status" ADD VALUE 'refunded';
ALTER TYPE "payment_event_type" ADD VALUE 'refunded';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN "refunded_amount" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN "refunded_at" TIMESTAMPTZ(3);

ALTER TABLE "payment_summary_entries" ADD COLUMN "refunded_amount" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL DEFAULT uuidv7(),
    "payment_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "reason" VARCHAR(32),
    "requested_amount" BIGINT,
    "failure_code" VARCHAR(40),
    "provider_reference" VARCHAR(64),
    "idempotency_key" VARCHAR(255) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "lease_token" UUID,
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "succeeded_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "payment_events" ADD COLUMN "refund_id" UUID,
ADD COLUMN "amount" BIGINT;

-- CreateIndex
CREATE UNIQUE INDEX "refunds_merchant_id_idempotency_key_key" ON "refunds"("merchant_id", "idempotency_key");
CREATE INDEX "refunds_payment_id_id_idx" ON "refunds"("payment_id", "id" DESC);
CREATE INDEX "refunds_merchant_id_id_idx" ON "refunds"("merchant_id", "id");

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Written by hand (data-model.md): rules the schema language cannot express.
-- Partial indexes: due pending refunds for the worker, and pending refunds per payment
-- for the refundable sum.
CREATE INDEX "refunds_due_idx" ON "refunds"("next_attempt_at") WHERE "status" = 'pending';
CREATE INDEX "refunds_pending_payment_idx" ON "refunds"("payment_id") WHERE "status" = 'pending';

ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "refunds_requested_amount_check" CHECK ("requested_amount" IS NULL OR "requested_amount" > 0),
  ADD CONSTRAINT "refunds_currency_check" CHECK ("currency" IN ('BRL', 'USD', 'EUR')),
  ADD CONSTRAINT "refunds_status_check" CHECK ("status" IN ('pending', 'succeeded', 'failed')),
  ADD CONSTRAINT "refunds_reason_check" CHECK ("reason" IN ('duplicate', 'fraudulent', 'requested_by_customer')),
  ADD CONSTRAINT "refunds_failed_fields_check"
    CHECK (("status" = 'failed') = ("failure_code" IS NOT NULL AND "failed_at" IS NOT NULL)),
  ADD CONSTRAINT "refunds_failure_code_check" CHECK ("failure_code" IN ('refund_declined', 'provider_unavailable')),
  ADD CONSTRAINT "refunds_succeeded_fields_check" CHECK (("status" = 'succeeded') = ("succeeded_at" IS NOT NULL)),
  ADD CONSTRAINT "refunds_attempts_check" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "refunds_lease_check" CHECK (("locked_until" IS NULL) = ("lease_token" IS NULL));

ALTER TABLE "payment_summary_entries" ADD CONSTRAINT "payment_summary_entries_refunded_amount_check"
  CHECK ("refunded_amount" >= 0);

-- The simulated provider also records refunds.
ALTER TABLE "fake_provider_operations" DROP CONSTRAINT "fake_provider_operations_operation_check",
  ADD CONSTRAINT "fake_provider_operations_operation_check"
    CHECK ("operation" IN ('authorize', 'capture', 'void', 'refund'));
ALTER TABLE "fake_provider_operations" DROP CONSTRAINT "fake_provider_operations_outcome_check",
  ADD CONSTRAINT "fake_provider_operations_outcome_check"
    CHECK ("outcome" = 'succeeded' OR ("outcome" = 'declined' AND "operation" IN ('authorize', 'refund')));
ALTER TABLE "fake_provider_operations" DROP CONSTRAINT "fake_provider_operations_decline_code_check",
  ADD CONSTRAINT "fake_provider_operations_decline_code_check"
    CHECK ("decline_code" IN ('card_declined', 'insufficient_funds', 'refund_declined'));

-- Webhook endpoints may subscribe to refund events; an explicit list holds 1-9 types.
CREATE OR REPLACE FUNCTION "webhook_event_types_valid"(types text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT types = ARRAY['*']::text[]
      OR (cardinality(types) BETWEEN 1 AND 9
          AND types <@ ARRAY['payment.created', 'payment.authorized', 'payment.failed',
                             'payment.captured', 'payment.canceled', 'payment.refunded',
                             'refund.created', 'refund.succeeded', 'refund.failed']::text[]
          AND cardinality(types) = (SELECT count(DISTINCT t) FROM unnest(types) AS t))
$$;
