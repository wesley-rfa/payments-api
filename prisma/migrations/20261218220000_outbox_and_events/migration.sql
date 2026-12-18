-- AlterTable
-- Hand-written (research R2): add the column, number existing history 1..n per
-- payment with the created entry first, then require it.
ALTER TABLE "payment_events" ADD COLUMN     "sequence" INTEGER;

UPDATE "payment_events" AS e
SET "sequence" = n.seq
FROM (
  SELECT "id", row_number() OVER (
    PARTITION BY "payment_id"
    ORDER BY ("type" <> 'created'), "occurred_at", "id"
  ) AS seq
  FROM "payment_events"
) AS n
WHERE e."id" = n."id";

ALTER TABLE "payment_events" ALTER COLUMN "sequence" SET NOT NULL;

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "schema_version" SMALLINT NOT NULL,
    "aggregate_type" VARCHAR(32) NOT NULL,
    "aggregate_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "correlation_id" VARCHAR(128),
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "processed_events" (
    "consumer" VARCHAR(64) NOT NULL,
    "event_id" UUID NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("consumer","event_id")
);

-- CreateTable
CREATE TABLE "payment_summary_entries" (
    "payment_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "amount" BIGINT NOT NULL,
    "status" "payment_status" NOT NULL,
    "sequence" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_summary_entries_pkey" PRIMARY KEY ("payment_id")
);

-- CreateIndex
CREATE INDEX "outbox_events_published_at_id_idx" ON "outbox_events"("published_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_aggregate_sequence_key" ON "outbox_events"("aggregate_type", "aggregate_id", "sequence");

-- CreateIndex
CREATE INDEX "processed_events_processed_at_idx" ON "processed_events"("processed_at");

-- CreateIndex
CREATE INDEX "payment_summary_entries_merchant_id_idx" ON "payment_summary_entries"("merchant_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_payment_id_sequence_key" ON "payment_events"("payment_id", "sequence");

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written (data-model.md): CHECKs Prisma cannot express.
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_sequence_check" CHECK ("sequence" >= 1);
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_type_check"
  CHECK ("type" ~ '^[a-z]+(\.[a-z_]+)+$');
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_schema_version_check" CHECK ("schema_version" >= 1);
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_sequence_check" CHECK ("sequence" >= 1);
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_attempts_check" CHECK ("attempts" >= 0);
ALTER TABLE "payment_summary_entries" ADD CONSTRAINT "payment_summary_entries_currency_check"
  CHECK ("currency" IN ('BRL', 'USD', 'EUR'));
ALTER TABLE "payment_summary_entries" ADD CONSTRAINT "payment_summary_entries_amount_check" CHECK ("amount" > 0);
ALTER TABLE "payment_summary_entries" ADD CONSTRAINT "payment_summary_entries_sequence_check" CHECK ("sequence" >= 1);
