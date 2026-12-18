# Quickstart: Refunds

Prerequisites: the stack from the README (`docker compose up -d --build --wait`) with `REFUND_RETRY_BASE_MS=1000` added to `.env` for the run, a merchant key in `KEY`, and the helpers `pay` and `act` from the feature 003 quickstart. A helper for refunds:

```bash
refund() { # refund <paymentId> [json body]
  curl -s -X POST localhost:3100/v1/payments/$1/refunds -H "authorization: Bearer $KEY" \
    -H "idempotency-key: $(uuidgen)" -H 'content-type: application/json' -d "${2:-{\}}"
}
captured() { local p; p=$(pay); act $p confirm ${1:-pm_test_success} >/dev/null; act $p capture >/dev/null; echo $p; }
```

## 1. Partial, then full refund

```bash
P=$(captured)                                   # 10.50 BRL from the pay helper
refund $P '{"amount":300,"reason":"requested_by_customer"}' | jq '{status, amount}'
refund $P | jq '{status, amount}'
curl -s localhost:3100/v1/payments/$P -H "authorization: Bearer $KEY" | jq '{status, refundedAmount, refundedAt}'
```

Expected: `succeeded` 300, then `succeeded` 750, then the payment `refunded` with `refundedAmount` 1050.

## 2. Too much, wrong state

```bash
P=$(captured); refund $P '{"amount":999999}' | jq '{code, details}'
P2=$(pay); refund $P2 | jq '{code, details}'
```

Expected: `409 REFUND_EXCEEDS_REFUNDABLE` with `refundableAmount` 1050; `409 PAYMENT_INVALID_TRANSITION` with `currentStatus: pending`, `action: refund`.

## 3. Declined and late refunds

```bash
P=$(captured pm_test_refund_declined); refund $P | jq '{status, failureCode}'
P=$(captured pm_test_refund_timeout); R=$(refund $P); echo "$R" | jq '{status}'
sleep 3; curl -s localhost:3100/v1/refunds/$(echo "$R" | jq -r .id) -H "authorization: Bearer $KEY" | jq '{status}'
```

Expected: `failed` with `refund_declined`; `pending` (answer `202`), then `succeeded` (the worker retried with the same refund identity).

## 4. Idempotent repeat

```bash
P=$(captured); K=$(uuidgen)
for i in 1 2 3; do curl -s -X POST localhost:3100/v1/payments/$P/refunds -H "authorization: Bearer $KEY" \
  -H "idempotency-key: $K" -H 'content-type: application/json' -d '{"amount":100}' | jq -r .id; done
curl -s localhost:3100/v1/payments/$P/refunds -H "authorization: Bearer $KEY" | jq '.data | length'
```

Expected: the same refund id three times, and one refund in the list.

## 5. Events

With the receiver of the feature 005 quickstart registered for `*`, refund a captured payment. Expected: `refund.created`, `refund.succeeded` and `payment.refunded`, each with a valid signature; `GET /v1/payment-summary` shows `refundedAmount` per group and a `refunded` group.

## Success criteria checks

- SC-001: `test/refund-concurrency.e2e-spec.ts` (20 concurrent refunds, 20 runs).
- SC-002: `test/refund-retries.e2e-spec.ts`.
- SC-004, SC-005, SC-006: `test/refunds.e2e-spec.ts`.
- SC-007: `test/refund-events.e2e-spec.ts`.
