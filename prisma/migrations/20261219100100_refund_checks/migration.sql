-- Hand-written (data-model.md): CHECKs that mention the new 'refunded' values,
-- separate from the previous migration because the enum values must be committed first.
ALTER TABLE "payments" DROP CONSTRAINT "payments_authorized_fields_check",
  ADD CONSTRAINT "payments_authorized_fields_check"
    CHECK ("status" NOT IN ('authorized', 'captured', 'refunded')
           OR ("authorized_at" IS NOT NULL AND "provider_reference" IS NOT NULL));

ALTER TABLE "payments" DROP CONSTRAINT "payments_captured_fields_check",
  ADD CONSTRAINT "payments_captured_fields_check"
    CHECK ("status" NOT IN ('captured', 'refunded') OR "captured_at" IS NOT NULL);

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_refunded_amount_check"
    CHECK ("refunded_amount" >= 0 AND "refunded_amount" <= "amount"),
  ADD CONSTRAINT "payments_refunded_fields_check"
    CHECK (("status" = 'refunded') = ("refunded_amount" = "amount")),
  ADD CONSTRAINT "payments_refunded_at_check"
    CHECK (("status" = 'refunded') = ("refunded_at" IS NOT NULL)),
  ADD CONSTRAINT "payments_refunded_status_check"
    CHECK ("refunded_amount" = 0 OR "status" IN ('captured', 'refunded'));

ALTER TABLE "payment_events"
  ADD CONSTRAINT "payment_events_refund_fields_check"
    CHECK (("type" = 'refunded') = ("refund_id" IS NOT NULL AND "amount" IS NOT NULL)),
  ADD CONSTRAINT "payment_events_amount_check" CHECK ("amount" IS NULL OR "amount" > 0),
  ADD CONSTRAINT "payment_events_refunded_transition_check"
    CHECK ("type" <> 'refunded' OR ("from_status" = 'captured' AND "to_status" IN ('captured', 'refunded')));
