# Quickstart: Transactional Outbox and Domain Events

Prerequisites: the stack from the README (`docker compose up -d --build --wait`), a merchant key in `KEY` and the helpers `pay` and `act` from the feature 003 quickstart. RabbitMQ management UI: http://localhost:15673 (user and password from `.env`).

## 1. Events for a payment

```bash
P=$(pay); act $P confirm pm_test_success >/dev/null; act $P capture >/dev/null
docker compose exec postgres psql -U payments -d payments -c \
  "select type, sequence, published_at is not null as published from outbox_events where payment_id = '$P' order by sequence"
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

Publish a malformed message to the exchange from the management UI (routing key `payment.created`, payload `{}`). After 5 attempts (about 15 s with the default delays), it is in `payments.summary.dlq` with an `x-error` header.

## Success criteria checks

- SC-001, SC-002, SC-004, SC-005, SC-006, SC-007, SC-008: e2e suite.
- SC-003: e2e latency check, and step 1 on the compose stack.
