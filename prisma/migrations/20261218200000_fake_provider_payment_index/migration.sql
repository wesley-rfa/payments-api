-- The fake provider looks operations up by payment while a payment row lock is held.
CREATE INDEX "fake_provider_operations_payment_reference_operation_idx" ON "fake_provider_operations"("payment_reference", "operation");
