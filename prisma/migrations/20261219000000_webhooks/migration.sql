-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "event_types" TEXT[] NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "secret_ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "endpoint_id" UUID NOT NULL,
    "merchant_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_type" VARCHAR(64) NOT NULL,
    "body" TEXT NOT NULL,
    "correlation_id" VARCHAR(128),
    "status" VARCHAR(16) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(3),
    "lease_token" UUID,
    "last_attempt_at" TIMESTAMPTZ(3),
    "last_status_code" INTEGER,
    "last_error" VARCHAR(500),
    "delivered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_endpoint_event_key" ON "webhook_deliveries"("endpoint_id", "event_id");

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_endpoint_id_fkey" FOREIGN KEY ("endpoint_id") REFERENCES "webhook_endpoints"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_merchant_id_fkey" FOREIGN KEY ("merchant_id") REFERENCES "merchants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Written by hand: rules the schema language cannot express (data-model.md).
-- '{*}', or 1-5 distinct payment event types. A function, because CHECK cannot hold a subquery.
CREATE FUNCTION "webhook_event_types_valid"(types text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT types = ARRAY['*']::text[]
      OR (cardinality(types) BETWEEN 1 AND 5
          AND types <@ ARRAY['payment.created', 'payment.authorized', 'payment.failed',
                             'payment.captured', 'payment.canceled']::text[]
          AND cardinality(types) = (SELECT count(DISTINCT t) FROM unnest(types) AS t))
$$;

ALTER TABLE "webhook_endpoints"
  ADD CONSTRAINT "webhook_endpoints_status_check" CHECK ("status" IN ('enabled', 'disabled')),
  ADD CONSTRAINT "webhook_endpoints_event_types_check" CHECK ("webhook_event_types_valid"("event_types")),
  ADD CONSTRAINT "webhook_endpoints_secret_check" CHECK (
    ("deleted_at" IS NULL AND "secret_ciphertext" LIKE 'v1.%') OR ("deleted_at" IS NOT NULL AND "secret_ciphertext" = '')
  );

ALTER TABLE "webhook_deliveries"
  ADD CONSTRAINT "webhook_deliveries_status_check" CHECK ("status" IN ('pending', 'delivered', 'dead', 'canceled')),
  ADD CONSTRAINT "webhook_deliveries_attempts_check" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "webhook_deliveries_last_status_code_check" CHECK ("last_status_code" BETWEEN 100 AND 599),
  ADD CONSTRAINT "webhook_deliveries_delivered_check" CHECK (("status" = 'delivered') = ("delivered_at" IS NOT NULL)),
  ADD CONSTRAINT "webhook_deliveries_lease_check" CHECK (("locked_until" IS NULL) = ("lease_token" IS NULL));

-- Listing (ids are UUID v7: newest first is id DESC).
CREATE INDEX "webhook_endpoints_merchant_id_idx" ON "webhook_endpoints" ("merchant_id", "id" DESC) WHERE "deleted_at" IS NULL;
CREATE INDEX "webhook_deliveries_endpoint_id_idx" ON "webhook_deliveries" ("endpoint_id", "id" DESC);
-- Claiming due deliveries and counting attempts in flight per endpoint.
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" ("next_attempt_at") WHERE "status" = 'pending';
CREATE INDEX "webhook_deliveries_in_flight_idx" ON "webhook_deliveries" ("endpoint_id", "locked_until") WHERE "status" = 'pending';
-- Retention of finished deliveries.
CREATE INDEX "webhook_deliveries_finished_idx" ON "webhook_deliveries" ("updated_at") WHERE "status" <> 'pending';
