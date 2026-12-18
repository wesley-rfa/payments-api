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

| #   | Feature                                                                                                | Status  |
| --- | ------------------------------------------------------------------------------------------------------ | ------- |
| 000 | [Project foundation](specs/000-project-foundation/spec.md): config, errors, i18n, health, shutdown, CI | ✅ done |
| 001 | Merchants and API keys (hashed keys, rotation, rate limiting)                                          | planned |
| 002 | Create payment with idempotency keys                                                                   | planned |
| 003 | Payment state machine and fake provider                                                                | planned |
| 004 | Transactional outbox and domain events                                                                 | planned |
| 005 | Merchant webhooks with HMAC signatures, retries and a dead-letter queue                                | planned |
| 006 | Full and partial refunds                                                                               | planned |
| 007 | Observability (OpenTelemetry, Prometheus) and OpenAPI                                                  | planned |
| 008 | Load testing (k6) and showcase                                                                         | planned |

## Architecture

```mermaid
flowchart LR
    client(["Client / merchant"]) -->|HTTPS + Accept-Language| api

    subgraph api["payments-api · NestJS"]
        direction TB
        pipeline["helmet → request id → JSON body limit"] --> routes["/v1 routes · /health/*"]
        routes --> filter["Problem Details filter · en / pt-BR"]
    end

    api -->|Prisma 7| pg[("PostgreSQL 19")]
    api -->|ioredis| redis[("Redis 8")]
    api -->|amqplib| mq[["RabbitMQ 4"]]
    orchestrator(["Orchestrator / Docker"]) -.->|/health/live · /health/ready| api
```

Business routes live under `/v1`. Health checks live outside the version prefix:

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
├── infrastructure/    prisma/, redis/, rabbitmq/ clients and health indicators
├── shared/            errors (Problem Details), validation, i18n, logging, http
├── i18n/              en and pt-BR message catalogs
├── app.setup.ts       HTTP pipeline shared by main.ts and the e2e tests
├── shutdown.ts        graceful shutdown
└── main.ts
test/                  e2e suites (Testcontainers) and repository checks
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
