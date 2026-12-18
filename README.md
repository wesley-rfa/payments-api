# payments-api

[![CI](https://github.com/wesley-rfa/payments-api/actions/workflows/ci.yml/badge.svg)](https://github.com/wesley-rfa/payments-api/actions/workflows/ci.yml)
[![CodeQL](https://github.com/wesley-rfa/payments-api/actions/workflows/codeql.yml/badge.svg)](https://github.com/wesley-rfa/payments-api/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **Simulated payments API, built as a portfolio project. No real money moves and no real card data is accepted.**

A Stripe-like payment gateway built with NestJS 12, PostgreSQL 19, Redis 8 and RabbitMQ 4. It exists to show,
in working and tested code, the patterns a payments backend needs: idempotent writes, a payment state
machine with database locking, the transactional outbox, signed webhooks with retries, and observability.

Every feature goes through a written spec, plan and task list first ([Spec Kit](https://github.com/github/spec-kit)),
and every technical decision is recorded in plain language in [`docs/decisions.md`](docs/decisions.md).

## Roadmap

| #   | Feature                                                                                                                                          | Status  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| 000 | [Project foundation](specs/000-project-foundation/spec.md): config, errors, i18n, health, shutdown, CI                                           | ✅ done |
| 001 | [Merchants and API keys](specs/001-merchants-and-api-keys/spec.md): hashed keys, rotation, rate limiting                                         | ✅ done |
| 002 | [Create payment with idempotency keys](specs/002-create-payment-with-idempotency/spec.md): exactly once under retries, concurrency and crashes   | ✅ done |
| 003 | [Payment state machine and fake provider](specs/003-payment-state-machine-and-fake-provider/spec.md): confirm, capture, cancel, history, outages | ✅ done |
| 004 | [Transactional outbox and domain events](specs/004-outbox-and-domain-events/spec.md): relay, idempotent consumers, retry and DLQ                 | ✅ done |
| 005 | [Merchant webhooks with retries](specs/005-merchant-webhooks-with-retries/spec.md): HMAC signatures, SSRF guards, backoff, dead deliveries       | ✅ done |
| 006 | [Full and partial refunds](specs/006-refunds/spec.md): reserve-call-finish, pending amounts held, background completion                          | ✅ done |
| 007 | Observability (OpenTelemetry, Prometheus) and OpenAPI                                                                                            | planned |
| 008 | Load testing (k6) and showcase                                                                                                                   | planned |

## Architecture

```mermaid
flowchart LR
    client(["Client / merchant"]) -->|HTTPS + Accept-Language| api

    subgraph api["payments-api · NestJS"]
        direction TB
        pipeline["helmet → request id → JSON body limit"] --> guards["auth guard → rate limit per key"]
        guards --> idem["idempotency interceptor (write routes)"]
        idem --> routes["/v1 routes · /health/* (public)"]
        routes --> filter["Problem Details filter · en / pt-BR"]
    end

    api -->|Prisma 7 · merchants, payments, history, idempotency records| pg[("PostgreSQL 19")]
    api -->|authorize · capture · void| provider["fake provider (own module and pool)"]
    provider -->|its own memory| pg
    api -->|ioredis · rate-limit counters| redis[("Redis 8")]
    api -->|amqplib · outbox relay publishes, consumers read| mq[["RabbitMQ 4"]]
    api -->|signed POST · HTTPS · retries| merchant(["Merchant webhook endpoints"])
    orchestrator(["Orchestrator / Docker"]) -.->|/health/live · /health/ready| api
```

Business routes live under `/v1` and need an API key (`Authorization: Bearer sk_test_…`), except where marked
public. Keys are stored only as SHA-256 hashes and compared in constant time; each key may make
`RATE_LIMIT_PER_MINUTE` requests per minute across all API instances.

Write routes accept an `Idempotency-Key` header (required when creating a payment). A retry with the same key and
body returns the first answer with `Idempotent-Replayed: true` and never runs twice; concurrent duplicates wait for
the first request and get its answer; the same key with another body gets `422`. Amounts are integer minor units
(`1050` BRL is R$ 10,50).

```mermaid
sequenceDiagram
    participant C as Merchant
    participant A as API
    participant DB as PostgreSQL
    C->>A: POST /v1/payments (Idempotency-Key: K)
    A->>DB: INSERT idempotency_keys … ON CONFLICT DO UPDATE … RETURNING
    alt key is new: this request owns it
        A->>DB: INSERT payments (unique merchant + K)
        A->>DB: store 201 + body (token-guarded)
        A-->>C: 201 payment
    else same key, same body, already done
        A-->>C: 201 same body, Idempotent-Replayed: true
    else same key, still running
        A->>DB: poll until done (≤ 10 s)
        A-->>C: 201 same body (or 409 + Retry-After)
    else same key, different body
        A-->>C: 422 IDEMPOTENCY_KEY_MISMATCH
    end
```

A payment moves through a small state machine. Every change takes a row lock, calls the (simulated) provider,
and writes the new status and a history entry in one transaction, so concurrent requests can never both succeed:

```mermaid
stateDiagram-v2
    [*] --> pending: POST /v1/payments
    pending --> authorized: confirm (provider approves)
    pending --> failed: confirm (provider declines)
    pending --> canceled: cancel
    authorized --> captured: capture
    authorized --> canceled: cancel (void)
    captured --> captured: partial refund
    captured --> refunded: refund of what is left
    failed --> [*]
    captured --> [*]
    canceled --> [*]
    refunded --> [*]
```

Any other action answers `409 PAYMENT_INVALID_TRANSITION`. If the provider is down or too slow the payment does not
change and the answer is `503 PROVIDER_UNAVAILABLE` with `Retry-After`; the provider remembers every operation by
key, so trying again never authorizes or captures twice. Instead of card data the merchant sends a test token:
`pm_test_success`, `pm_test_declined`, `pm_test_insufficient_funds`, `pm_test_provider_unavailable`,
`pm_test_flaky` or `pm_test_timeout`.

A captured payment can be refunded, in full or in parts, as many times as money is left. The refund is reserved
under the payment's lock (pending refunds count as reserved), the provider is called with no lock held, and the
answer is recorded under the lock again. If the provider's answer is unknown the merchant gets `202` with a
`pending` refund, and a background worker finishes it with the same provider key, so it is never refunded twice:

```mermaid
sequenceDiagram
    participant C as Merchant
    participant A as API
    participant DB as PostgreSQL
    participant P as Provider
    participant W as Refund worker
    C->>A: POST /v1/payments/:id/refunds (Idempotency-Key)
    A->>DB: lock payment · check captured and refundable · insert pending refund (lease) · refund.created
    A->>P: refund (key = refund id)
    alt approved or declined
        A->>DB: lock payment · refund succeeded (payment refundedAmount, history, events) or failed
        A-->>C: 201 refund
    else unavailable or timeout
        A->>DB: attempts + 1 · next attempt later
        A-->>C: 202 pending refund
        loop until it ends
            W->>DB: claim due refunds (lease, SKIP LOCKED)
            W->>P: refund (same key)
            W->>DB: finish, or retry with backoff
        end
    end
```

| Endpoint                        | Purpose                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| `POST /v1/payments/:id/refunds` | refund `amount` (omitted: everything left) with an optional `reason`; `Idempotency-Key` required |
| `GET /v1/payments/:id/refunds`  | the payment's refunds, newest first                                                              |
| `GET /v1/refunds/:id`           | one refund                                                                                       |

A refund above what is left answers `409 REFUND_EXCEEDS_REFUNDABLE` with `details.refundableAmount`. The refund test
tokens `pm_test_refund_declined`, `pm_test_refund_unavailable` and `pm_test_refund_timeout` pay like
`pm_test_success` and only change what happens to their refunds.

Every payment and refund change also writes a domain event (`payment.created`, `refund.succeeded`, …) to an outbox table in
the same transaction. A relay sends waiting events to RabbitMQ and marks them only after the broker confirms, so an
event is never lost and never announces a change that was rolled back. Consumers record each event id in an inbox
table in the same transaction as their effect, so duplicates count once:

```mermaid
sequenceDiagram
    participant A as API
    participant DB as PostgreSQL
    participant R as Outbox relay
    participant MQ as RabbitMQ
    participant S as Summary consumer
    A->>DB: BEGIN · update payment · history · outbox row · COMMIT
    loop every 500 ms
        R->>DB: claim waiting rows (lease, SKIP LOCKED)
        R->>MQ: publish (mandatory, persistent)
        MQ-->>R: confirm
        R->>DB: mark published
    end
    MQ->>S: payment.captured
    S->>DB: BEGIN · inbox insert (skip if seen) · upsert summary if newer · COMMIT
    S->>MQ: ack
    Note over S,MQ: on failure: retry queue with 1 s, 2 s, 4 s… then the dead-letter queue
```

The first consumer keeps `GET /v1/payment-summary`: count and amount of the merchant's payments per currency and
status, a few seconds behind. Envelope and routing keys: [`payment-event.schema.json`](specs/004-outbox-and-domain-events/contracts/payment-event.schema.json).

A message that keeps failing ends in `payments.summary.dlq` with `x-attempt` and `x-error` headers. After fixing the
cause, move it back to `payments.summary` in the management UI (http://localhost:15673, queue → "Move messages");
the inbox makes the redrive safe.

Merchants register webhook endpoints and receive every payment and refund event as a signed `POST`. A second consumer turns
each event into one delivery row per subscribed endpoint; a worker sends due rows, records each attempt, and retries
with exponential backoff and jitter (10 attempts over about 4 to 8.5 hours) before setting the delivery aside as
`dead`, where the merchant can see it and send it again:

```mermaid
sequenceDiagram
    participant MQ as RabbitMQ
    participant D as Dispatcher
    participant DB as PostgreSQL
    participant W as Delivery worker
    participant M as Merchant endpoint
    MQ->>D: payment.captured
    D->>DB: BEGIN · inbox insert · one pending delivery per subscribed endpoint · COMMIT
    loop every 200 ms, for free slots only
        W->>DB: claim due deliveries (lease + token, ≤ 2 per endpoint)
        W->>W: check URL and DNS (no private addresses)
        W->>M: POST body, Payments-Signature: t=…,v1=HMAC
        alt 2xx within 5 s
            W->>DB: delivered
        else error, timeout, other status or redirect
            W->>DB: retry later (backoff + jitter) or dead after the last attempt
        end
    end
```

Endpoints must be public HTTPS URLs: loopback, private, link-local and reserved addresses are refused when
registered and checked again on every attempt, after DNS resolution (SSRF protection). The signing secret is shown
once and stored encrypted. To verify a webhook, recompute `HMAC-SHA-256(secret, "<t>.<raw body>")`, compare it in
constant time with `v1`, reject a `t` older than 5 minutes, and deduplicate on `Payments-Event-Id`; the
[contract](specs/005-merchant-webhooks-with-retries/contracts/webhook-signature.md) has a ready Node.js function.

| Endpoint                                                                  | Purpose                                                                              |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `POST /v1/webhook-endpoints`                                              | register a URL (`eventTypes` defaults to `["*"]`); the secret is in this answer only |
| `GET`, `PATCH`, `DELETE /v1/webhook-endpoints/:id`                        | read, change URL, types or `status` (`enabled` / `disabled`), delete                 |
| `POST /v1/webhook-endpoints/:id/rotate-secret`                            | new secret, used from the next attempt on                                            |
| `GET /v1/webhook-endpoints/:id/deliveries`                                | deliveries with status, attempts, last status code or error                          |
| `GET /v1/webhook-deliveries/:id`, `POST /v1/webhook-deliveries/:id/retry` | read one, send a delivered or dead one again                                         |

For a local receiver run `node test/support/receiver-cli.mjs 4000` and set `WEBHOOK_ALLOW_HTTP=true` and
`WEBHOOK_ALLOWED_PRIVATE_HOSTS=host.docker.internal` in `.env` (the app refuses both in production); register
`http://host.docker.internal:4000/hooks`.

Health checks live outside the version prefix:

- `/health/live` never touches dependencies.
- `/health/ready` reports `database`, `cache` and `broker`, and answers `503` while one is down or while the service
  is shutting down.

On `SIGTERM` the service reports `shutting_down`, stops accepting connections, finishes in-flight requests,
then closes its clients. A watchdog forces exit if draining takes too long.

## Try it in two minutes

Requirements: Docker. For development without Docker you also need Node.js 26 (`nvm use`).

```bash
cp .env.example .env
docker compose up -d --build --wait     # api on http://localhost:3100
curl -s localhost:3100/health/ready
curl -s localhost:3100/v1/nope -H 'Accept-Language: pt-BR'
```

Onboard a merchant with the operator key from `.env`, then use the merchant's key. The key is shown only in this
response:

```bash
OP=$(grep ^OPERATOR_API_KEY .env | cut -d= -f2)
KEY=$(curl -s -X POST localhost:3100/v1/admin/merchants -H "authorization: Bearer $OP" \
  -H 'content-type: application/json' -d '{"name":"Acme","email":"ops@acme.test"}' | jq -r .apiKey.key)
curl -s localhost:3100/v1/merchants/me -H "authorization: Bearer $KEY"
curl -s localhost:3100/v1/api-keys -H "authorization: Bearer $KEY"

# Create a payment; run it twice: the second answer is a replay of the first
curl -si -X POST localhost:3100/v1/payments -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' -H 'idempotency-key: order-1001' \
  -d '{"amount":1050,"currency":"BRL","description":"Order 1001"}'
curl -s localhost:3100/v1/payments -H "authorization: Bearer $KEY"

# Authorize, capture and read the history of a payment
ID=$(curl -s -X POST localhost:3100/v1/payments -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' -H "idempotency-key: order-$RANDOM" \
  -d '{"amount":2500,"currency":"BRL"}' | jq -r .id)
curl -s -X POST localhost:3100/v1/payments/$ID/confirm -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' -d '{"paymentMethod":"pm_test_success"}'
curl -s -X POST localhost:3100/v1/payments/$ID/capture -H "authorization: Bearer $KEY"
curl -s localhost:3100/v1/payments/$ID/events -H "authorization: Bearer $KEY"

# The summary is built from events, a moment later
sleep 1 && curl -s localhost:3100/v1/payment-summary -H "authorization: Bearer $KEY"
```

The [Bruno](https://www.usebruno.com/) collection in [`bruno/`](bruno/) has ready-made requests. Open it in Bruno
and choose the `local` environment, or run it from the terminal:

```bash
cd bruno && npx @usebruno/cli run --env local
```

| Service                         | Host port    |
| ------------------------------- | ------------ |
| API                             | 3100         |
| PostgreSQL                      | 5434         |
| Redis                           | 6381         |
| RabbitMQ (AMQP / management UI) | 5673 / 15673 |

Stop everything with `docker compose down` (add `-v` to also delete the database volume).

## Development

```bash
nvm use && npm install          # also generates the Prisma client and installs git hooks
docker compose up -d postgres redis rabbitmq --wait
npm run start:dev               # watches src/, reads .env
```

| Command                              | What it does                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `npm run lint` / `npm run typecheck` | oxlint (type-aware) / TypeScript strict                                         |
| `npm test`                           | Unit tests (Vitest)                                                             |
| `npm run test:e2e`                   | End-to-end tests on real Postgres, Redis and RabbitMQ started by Testcontainers |
| `npm run test:cov`                   | Both suites with coverage; fails below 80% of lines                             |

Git hooks block commits that fail lint, type checks or unit tests, and commit messages that do not follow
[Conventional Commits](https://www.conventionalcommits.org). Every pull request runs lint, type checks, format,
unit and e2e tests with coverage, a production image check and CodeQL.

The app refuses to start with missing or invalid configuration. It lists every bad setting by name and never
prints its value. All settings are documented in [`.env.example`](.env.example).

## Error contract

Every error is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) Problem Details document with a stable,
untranslated `code` and a `title`/`detail` in the language the client asks for (`en` by default, `pt-BR`
supported):

```json
{
  "type": "https://github.com/wesley-rfa/payments-api/blob/main/docs/error-codes.md#validation_failed",
  "title": "Falha de validação",
  "status": 400,
  "detail": "Um ou mais campos são inválidos. Veja a lista de erros para detalhes.",
  "instance": "/v1/diagnostics/validation",
  "code": "VALIDATION_FAILED",
  "requestId": "5b0e1f7c-8f9c-4c55-9d8f-0d4b3f8a2e11",
  "errors": [
    {
      "path": "body.amount",
      "code": "too_small",
      "message": "deve ser no mínimo 1"
    }
  ]
}
```

Every response carries an `X-Request-Id` header, which is also written to the logs. The full list of codes is in
[`docs/error-codes.md`](docs/error-codes.md).

## Project layout

```
src/
├── config/            validated environment (Zod) and typed config service
├── health/            liveness and readiness
├── diagnostics/       test-only routes (absent in production)
├── modules/
│   ├── merchants/     domain/ application/ infrastructure/ http/: merchants and API keys
│   ├── payments/      domain/ application/ infrastructure/ http/: payments, state machine, history, refunds and their worker, domain events
│   ├── payment-summary/ read model fed only by payment events (first consumer)
│   ├── webhooks/      domain/ application/ infrastructure/ http/: endpoints, dispatcher, delivery worker, retention
│   └── fake-provider/ simulated payment provider with its own memory and pool (no real money)
├── infrastructure/    prisma/, redis/, rabbitmq/ clients; messaging/ (publisher, consumer base, topology); outbox/ (relay, purge)
├── shared/            auth (global guard), rate-limit, idempotency, pagination, errors, validation, i18n, logging, http, context, events, retry
├── i18n/              en and pt-BR message catalogs
├── app.setup.ts       HTTP pipeline shared by main.ts and the e2e tests
├── shutdown.ts        graceful shutdown
└── main.ts
test/                  e2e suites (Testcontainers) and repository checks
prisma/                schema and migrations
specs/                 one folder per feature: spec, plan, tasks, contracts
docs/                  decisions, error codes, open questions
bruno/                 request collection
```

## Docs

- [`specs/`](specs/): what each feature does and why, before any code
- [`docs/decisions.md`](docs/decisions.md): technical decisions, alternatives and consequences
- [`docs/error-codes.md`](docs/error-codes.md): error catalog
- [`docs/open-questions.md`](docs/open-questions.md): product questions still open

## License

[MIT](LICENSE)
