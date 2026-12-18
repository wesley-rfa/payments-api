# Quickstart: Payment State Machine and Fake Provider

Prerequisites: the stack from the README (`cp .env.example .env && docker compose up -d --build --wait`) and a merchant key (`KEY`) from the merchants quickstart. The local `.env` allows 100 requests per minute per key; this guide uses fewer than 40.

Helper:

```bash
pay() { curl -s -X POST localhost:3100/v1/payments -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' -H "idempotency-key: $(uuidgen)" \
  -d '{"amount":1050,"currency":"BRL"}' | jq -r .id; }
act() { curl -s -X POST "localhost:3100/v1/payments/$1/$2" -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' ${3:+-d "{\"paymentMethod\":\"$3\"}"}; }
```

## 1. Happy path: authorize and capture

```bash
P=$(pay); act $P confirm pm_test_success | jq -c '{status,authorizedAt}'; act $P capture | jq -c '{status,capturedAt}'
```

Expected: `authorized`, then `captured`.

## 2. Decline

```bash
P=$(pay); act $P confirm pm_test_declined | jq -c '{status,failureCode}'
```

Expected: `failed`, `card_declined`. Then `act $P capture` → `409 PAYMENT_INVALID_TRANSITION`.

## 3. Cancel before and after authorization

```bash
P=$(pay); act $P cancel | jq -r .status
P=$(pay); act $P confirm pm_test_success >/dev/null; act $P cancel | jq -r .status
```

Expected: `canceled` twice.

## 4. Provider outage and timeout

```bash
P=$(pay); act $P confirm pm_test_provider_unavailable | jq -c '{status,code}'   # 503, payment still pending
P=$(pay); act $P confirm pm_test_timeout | jq -c '{status,code}'                # 503 after ~2 s
act $P confirm pm_test_timeout | jq -r .status                                   # authorized (provider's recorded outcome)
P=$(pay); act $P confirm pm_test_timeout >/dev/null; act $P cancel | jq -r .status   # canceled: the provider voids the recorded authorization
P=$(pay); act $P confirm pm_test_flaky | jq -r .status                         # authorized after an automatic retry
```

## 5. Concurrent captures

```bash
P=$(pay); act $P confirm pm_test_success >/dev/null
seq 20 | xargs -P20 -I{} curl -s -o /dev/null -w '%{http_code}\n' -X POST "localhost:3100/v1/payments/$P/capture" \
  -H "authorization: Bearer $KEY" | sort | uniq -c
```

Expected: `1 200` and `19 409`.

## 6. History

```bash
curl -s "localhost:3100/v1/payments/$P/events" -H "authorization: Bearer $KEY" | jq -c '[.data[] | {type,fromStatus,toStatus}]'
```

Expected: `created`, `authorized`, `captured`, in this order.

## Success criteria checks

- SC-001, SC-002, SC-003, SC-004, SC-006: covered by the e2e suite.
- SC-005: step 1 timed with `time` on the compose stack.

## Results (2026-12-18, compose stack on a laptop)

- Steps 1–6 gave the expected output: `authorized` → `captured`; `failed` + `card_declined`, then `409`; `canceled` twice; `503` for the outage and for the timeout, then `authorized` from the provider's memory; `canceled` after a timed-out confirm; `authorized` for the flaky token; history `created → authorized → captured`.
- Concurrent captures (step 5): `1 200` and `19 409`.
- SC-005, create + confirm + capture, 10 runs: 178–209 ms (median ~197 ms), well under 2 s.
- SC-001 in the e2e suite: one winner in 20 of 20 runs. SC-007: a pool of 4 with 16 simultaneous transitions answered only `200`, `409` and `503`.
