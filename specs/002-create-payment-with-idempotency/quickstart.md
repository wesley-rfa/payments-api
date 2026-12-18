# Quickstart: Create Payment with Idempotency

Prerequisites: the stack from the README (`cp .env.example .env && docker compose up -d --build --wait`) and a merchant key (`KEY`) from the merchants quickstart.

## 1. Create a payment

```bash
curl -si -X POST localhost:3100/v1/payments -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' -H 'idempotency-key: order-1001' \
  -d '{"amount":1050,"currency":"BRL","description":"Order 1001","metadata":{"orderId":"1001"}}'
```

Expected: `201`, `status: "pending"`, `amount: 1050`.

## 2. Retry it

Run the same command again. Expected: `201`, identical body, header `Idempotent-Replayed: true`; `GET /v1/payments` still lists one payment for `order-1001`.

## 3. Reuse the key with another body

Same key, `"amount":2000`. Expected: `422 IDEMPOTENCY_KEY_MISMATCH`.

## 4. Fire 50 identical requests at once

```bash
seq 50 | xargs -P50 -I{} curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:3100/v1/payments \
  -H "authorization: Bearer $KEY" -H 'content-type: application/json' -H 'idempotency-key: burst-1' \
  -d '{"amount":500,"currency":"USD"}' | sort | uniq -c
```

Expected: `50 201`, and one payment with `amount 500 USD` in the list.

## 5. Missing key, list and read

- Without `idempotency-key`: `400 IDEMPOTENCY_KEY_REQUIRED`.
- `GET /v1/payments?limit=2` → 2 items and `nextCursor`; follow it.
- `GET /v1/payments/<id>` → `200`; another merchant's id → `404 RESOURCE_NOT_FOUND`.

## 6. Existing endpoints

`POST /v1/api-keys` twice with `idempotency-key: new-key-1`: the second answer has the same `id` and `"key": null`, and only one key was created.

## Success criteria checks

- SC-001: covered by the e2e suite (50 concurrent requests, one payment, identical bodies) and by the
  concurrent `curl` step above on the compose stack.
- SC-005: measured on the compose stack with 80 sequential replays (under the 100 requests per minute
  per key of the local `.env`). The e2e suite only guards the median, because other test files share
  the CPU while it runs.

Results on 2026-12-18 (local machine, compose stack): 50 concurrent requests → 50 × `201`, 1 payment;
replay latency p50 2.3 ms, p95 3.6 ms, max 6.2 ms.
