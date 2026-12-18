# Quickstart: Merchant Webhooks with Retries

Prerequisites: the stack from the README with `WEBHOOK_ALLOW_HTTP=true` and `WEBHOOK_ALLOWED_PRIVATE_HOSTS=host.docker.internal` added to `.env` (both off in `.env.example`), a merchant key in `KEY`, and the helpers `pay` and `act` from the feature 003 quickstart. A receiver on the host: `node test/support/receiver-cli.mjs 4000` prints each request and answers with the status given by `RECEIVER_STATUS` (default 200). The API container reaches the host at `host.docker.internal`.

## 1. Register and receive

```bash
EP=$(curl -s -X POST localhost:3100/v1/webhook-endpoints -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' -d '{"url":"http://host.docker.internal:4000/hooks"}')
echo "$EP" | jq '{id, secret}'
P=$(pay); act $P confirm pm_test_success >/dev/null
```

Expected: the receiver prints `payment.created` and `payment.authorized`, each with a `Payments-Signature` that verifies with the secret ([contract](contracts/webhook-signature.md)).

## 2. Retries and dead deliveries

Restart the receiver with `RECEIVER_STATUS=500`, create a payment, and list the deliveries:

```bash
curl -s localhost:3100/v1/webhook-endpoints/$(echo "$EP" | jq -r .id)/deliveries -H "authorization: Bearer $KEY" | jq '.data[0] | {status, attempts, lastStatusCode, nextAttemptAt}'
```

Expected: `pending` with growing `attempts` and `nextAttemptAt`. With the default schedule it becomes `dead` after 4 to 8.5 hours; set `WEBHOOK_MAX_ATTEMPTS=3` and `WEBHOOK_RETRY_BASE_MS=1000` to see it in seconds.

## 3. Resend

Restart the receiver with status 200, then `POST /v1/webhook-deliveries/<id>/retry`. Expected: `202`, then `delivered`.

## 4. Blocked address

With both settings off, registering `https://127.0.0.1/hooks` or `http://example.com` answers `422 WEBHOOK_URL_NOT_ALLOWED`.

## Success criteria checks

SC-001 to SC-009: e2e suites (`test/webhook-*.e2e-spec.ts`).

## Results (2026-12-18, compose stack, Node 26, RabbitMQ 4.4)

Run with `WEBHOOK_ALLOW_HTTP=true`, `WEBHOOK_ALLOWED_PRIVATE_HOSTS=host.docker.internal`, `WEBHOOK_MAX_ATTEMPTS=3`
and `WEBHOOK_RETRY_BASE_MS=1000` added to `.env` for the run, then removed.

- Step 1: the receiver got `payment.created` and `payment.authorized` about 0.5 s after the requests, both with
  `signatureValid: true` (checked with the contract's `verify` and the secret from the registration answer).
- Step 2: with the receiver answering 500, the delivery was `pending` with `attempts: 1` after 1.5 s, and `dead` with
  `attempts: 3`, `lastStatusCode: 500` and `nextAttemptAt: null` after 7.5 s; the receiver saw exactly 3 requests.
- Step 3: `POST /v1/webhook-deliveries/<id>/retry` answered `202`; 1.5 s later the delivery was `delivered` with
  `attempts: 1` and `lastStatusCode: 200`.
- Step 4: `https://127.0.0.1/hooks` and `https://169.254.169.254/latest` answered `422 WEBHOOK_URL_NOT_ALLOWED`.
- The API logs of the run never contain the endpoint URL (only endpoint ids).
- Full gate on the branch: lint and typecheck clean, 566 unit and 359 e2e tests passing. Bruno collection: 35
  requests, 80/80 assertions.
