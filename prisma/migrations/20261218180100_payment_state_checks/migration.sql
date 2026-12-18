-- Hand-written (research R8): the database refuses a payment whose fields do not
-- match its status, even if a bug lets one through. Separate from the previous
-- migration because the new payment_status values must be committed first.
ALTER TABLE "payments" ADD CONSTRAINT "payments_failed_fields_check"
  CHECK (("status" = 'failed') = ("failure_code" IS NOT NULL AND "failed_at" IS NOT NULL));

ALTER TABLE "payments" ADD CONSTRAINT "payments_authorized_fields_check"
  CHECK ("status" NOT IN ('authorized', 'captured')
         OR ("authorized_at" IS NOT NULL AND "provider_reference" IS NOT NULL));

ALTER TABLE "payments" ADD CONSTRAINT "payments_captured_fields_check"
  CHECK ("status" <> 'captured' OR "captured_at" IS NOT NULL);

ALTER TABLE "payments" ADD CONSTRAINT "payments_canceled_fields_check"
  CHECK ("status" <> 'canceled' OR "canceled_at" IS NOT NULL);
