-- CreateEnum
CREATE TYPE "payment_event_type" AS ENUM ('created', 'authorized', 'failed', 'captured', 'canceled');

-- AlterEnum
-- The new values cannot be used in this same transaction (Postgres rule), so the
-- CHECKs that mention them live in the next migration, payment_state_checks.

ALTER TYPE "payment_status" ADD VALUE 'authorized';
ALTER TYPE "payment_status" ADD VALUE 'captured';
ALTER TYPE "payment_status" ADD VALUE 'failed';
ALTER TYPE "payment_status" ADD VALUE 'canceled';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "authorized_at" TIMESTAMPTZ(3),
ADD COLUMN     "canceled_at" TIMESTAMPTZ(3),
ADD COLUMN     "captured_at" TIMESTAMPTZ(3),
ADD COLUMN     "failed_at" TIMESTAMPTZ(3),
ADD COLUMN     "failure_code" VARCHAR(40),
ADD COLUMN     "payment_method" VARCHAR(40),
ADD COLUMN     "provider_reference" VARCHAR(64);

-- CreateTable
CREATE TABLE "payment_events" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "type" "payment_event_type" NOT NULL,
    "from_status" "payment_status",
    "to_status" "payment_status" NOT NULL,
    "failure_code" VARCHAR(40),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fake_provider_operations" (
    "id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "operation" VARCHAR(16) NOT NULL,
    "payment_reference" UUID NOT NULL,
    "amount" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "payment_method" VARCHAR(40),
    "outcome" VARCHAR(16) NOT NULL,
    "decline_code" VARCHAR(40),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fake_provider_operations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_events_payment_id_id_idx" ON "payment_events"("payment_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fake_provider_operations_idempotency_key_key" ON "fake_provider_operations"("idempotency_key");

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (research R8): known codes as CHECKs, easier to extend than enums.
ALTER TABLE "payments" ADD CONSTRAINT "payments_failure_code_check"
  CHECK ("failure_code" IN ('card_declined', 'insufficient_funds'));

ALTER TABLE "fake_provider_operations" ADD CONSTRAINT "fake_provider_operations_operation_check"
  CHECK ("operation" IN ('authorize', 'capture', 'void'));
ALTER TABLE "fake_provider_operations" ADD CONSTRAINT "fake_provider_operations_outcome_check"
  CHECK ("outcome" = 'succeeded' OR ("outcome" = 'declined' AND "operation" = 'authorize'));
ALTER TABLE "fake_provider_operations" ADD CONSTRAINT "fake_provider_operations_decline_code_check"
  CHECK ("decline_code" IN ('card_declined', 'insufficient_funds'));

-- Hand-written (research R3, FR-016): every existing payment starts its history
-- with a created event. All existing payments are pending.
INSERT INTO "payment_events" ("id", "payment_id", "merchant_id", "type", "from_status", "to_status", "occurred_at")
SELECT uuidv7(), "id", "merchant_id", 'created', NULL, 'pending', "created_at"
FROM "payments"
ORDER BY "created_at", "id";

