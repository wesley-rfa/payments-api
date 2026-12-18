# Quickstart: Transactional Outbox and Domain Events

Prerequisites: the stack from the README (`docker compose up -d --build --wait`), a merchant key in `KEY` and the helpers `pay` and `act` from the feature 003 quickstart. RabbitMQ management UI: http://localhost:15673 (user and password from `.env`).

## 1. Events for a payment

```bash
P=$(pay); act $P confirm pm_test_success >/dev/null; act $P capture >/dev/null
docker compose exec postgres psql -U payments -d payments -c \
  "select type, sequence, published_at is not null as published from outbox_events where aggregate_id = '$P' order by sequence"
```

Expected: `payment.created` 1, `payment.authorized` 2, `payment.captured` 3, all published.

## 2. Summary

```bash
sleep 2; curl -s localhost:3100/v1/payment-summary -H "authorization: Bearer $KEY" | jq
```

Expected: rows per currency and status, with `captured` counting the payment above.

## 3. Broker outage

```bash
docker compose stop rabbitmq
P=$(pay); act $P confirm pm_test_success | jq -r .status      # authorized: requests still work
docker compose exec postgres psql -U payments -d payments -c "select count(*) from outbox_events where published_at is null"
docker compose start rabbitmq
until [ "$(docker compose exec -T postgres psql -U payments -d payments -Atc "select count(*) from outbox_events where published_at is null")" = 0 ]; do sleep 1; done; echo drained
docker compose exec postgres psql -U payments -d payments -c "select count(*) from outbox_events where published_at is null"
```

Expected: waiting events while the broker is down, 0 after it is back.

## 4. Dead-letter queue

Publish a malformed message to the exchange from the management UI (routing key `payment.created`, payload `{}`). After 5 attempts (delays of 1, 2, 4 and 8 s, so about 15–20 s), it is in `payments.summary.dlq` with an `x-error` header.

## Success criteria checks

- SC-001, SC-002, SC-004, SC-005, SC-006, SC-007, SC-008: e2e suite.
- SC-003: e2e latency check, and step 1 on the compose stack.

## Results (2026-12-18, compose stack, Node 26, RabbitMQ 4.4)

- Step 1: `payment.created` 1, `payment.authorized` 2, `payment.captured` 3, all published within 1 s.
- Step 2: `[{"currency":"BRL","status":"captured","count":1,"amount":1050}]`.
- Step 3: with the broker stopped, confirm still answered `authorized` and 2 events waited; 6 s after the broker
  started, 0 were waiting and the summary showed both payments.
- Step 4: the malformed message (published with the management HTTP API) reached `payments.summary.dlq` after 20 s,
  with `x-attempt: 5` and `x-error: Invalid event envelope: id must be a UUID`.
- Full gate on the branch: lint and typecheck clean, 453 unit and 288 e2e tests passing. Bruno collection: 26
  requests, 62/62 assertions.
