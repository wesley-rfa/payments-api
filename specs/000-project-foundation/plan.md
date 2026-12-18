# Implementation Plan: Project Foundation

**Branch**: `000-project-foundation` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

Turn the NestJS 12 scaffold into the shared foundation every later feature builds on: a one-command
Docker Compose stack (API, PostgreSQL 19, Redis 8.12, RabbitMQ 4.4), startup configuration validation,
a single RFC 9457 error contract with stable codes and `en`/`pt-BR` messages, `/v1` URI versioning,
request ids and structured logs, liveness/readiness checks with graceful shutdown, local git hooks,
CI (lint, types, unit + e2e with Testcontainers, coverage, CodeQL, image build), Dependabot, and an
English README with diagram, MIT license and a Bruno collection. Research decisions: [research.md](./research.md).

## Technical Context

**Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM

**Primary Dependencies**: NestJS 12.7 (Express adapter), `@nestjs/config` 12 + Zod 4, `@nestjs/i18n` 1.0,
`@nestjs/terminus` 12.2, `nestjs-pino` 5.3 (pino 10), `helmet` 9, Prisma 7.10 (`@prisma/adapter-pg`),
`ioredis` 6, `amqplib` 2

**Storage**: PostgreSQL 19 (no tables in this feature; migration pipeline only), Redis 8.12, RabbitMQ 4.4

**Testing**: Vitest 4 (projects `unit` and `e2e`), Supertest, Testcontainers 12.2, V8 coverage (80% lines)

**Target Platform**: Linux container (`node:26-alpine`), local Docker Compose on macOS/Linux

**Project Type**: Web service (single REST API)

**Performance Goals**: Not a goal of this feature; load numbers come in 008

**Constraints**: Fixed ports 3100/5434/6381/5673/15673; readiness reacts within 10 s; shutdown within
`SHUTDOWN_TIMEOUT_MS` (10 s); body limit 100 KB; no secrets in logs or responses

**Scale/Scope**: ~15 source files, ~10 test files, CI and repo automation files

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How this plan complies |
|---|---|---|
| I. Simulated money, real engineering | Pass | No provider integration; production-grade setup |
| II. Clean module boundaries | Pass | `shared/` (cross-cutting), `infrastructure/` (clients), `health/`, `diagnostics/`; no domain yet |
| III. Correct money and state | N/A | No money or state in this feature |
| IV. Idempotency and reliable events | Deviation (justified) | `POST /v1/diagnostics/validation` takes no idempotency key: it has no side effects and does not exist in production. See Complexity Tracking |
| V. Consistent, internationalized API | Deviation (scheduled) | `/v1`, Problem Details, catalog codes, `en`/`pt-BR` delivered now; the code-generated OpenAPI document is delivered in 007 (the handwritten `contracts/openapi.yaml` is a design artifact, not the published doc) |
| VI. Secure and isolated by default | Deviation (scheduled) | helmet, body limit, env validation without values, `.env.example`, log redaction now; per-key rate limiting and isolation tests start in 001 with the first merchant data |
| VII. Observable and operable | Deviation (scheduled) | structured logs, request id, liveness/readiness, graceful shutdown now; tracing and metrics in 007 |
| VIII. Tested against real infrastructure | Pass | e2e with Testcontainers for all three dependencies; failure paths (dependency outage, bad config, signals) tested; 80% threshold |
| Workflow and quality gates | Pass | hooks, CI, PR template, squash merge |

Post-design re-check: passing with the deviations listed in Complexity Tracking, each recorded in
`docs/decisions.md`.

## Project Structure

### Documentation (this feature)

```text
specs/000-project-foundation/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/openapi.yaml
├── checklists/requirements.md
└── tasks.md            # /speckit-tasks
```

### Source Code (repository root)

```text
src/
├── main.ts                         # bootstrap: create app, configureApp, listen, shutdown watchdog
├── app.module.ts                   # composes modules; APP_FILTER / APP_PIPE
├── app.setup.ts                    # configureApp(app): helmet, body limit, versioning, shutdown hooks
├── config/
│   ├── env.schema.ts               # Zod schema + validateEnv() (lists all problems, no values)
│   ├── env.schema.spec.ts
│   └── app-config.service.ts       # typed getters over ConfigService
├── shared/
│   ├── errors/
│   │   ├── error-codes.ts          # catalog: code → status
│   │   ├── app.exception.ts        # AppException(code, params)
│   │   ├── validation-problem.exception.ts
│   │   ├── problem-details.filter.ts (+ .spec.ts)
│   │   ├── locale.ts               # locale fallback for errors raised before i18n middleware
│   │   └── problem-details.ts      # response type + builder
│   ├── validation/
│   │   └── problem-validation.pipe.ts (+ .spec.ts)
│   ├── http/
│   │   └── request-id.middleware.ts (+ .spec.ts)
│   └── logging/
│       └── logger.module.ts        # nestjs-pino (forRootAsync)
├── i18n/
│   ├── en/{errors,validation}.json
│   ├── pt-BR/{errors,validation}.json
│   └── translations.ts             # I18nTypes registration
├── infrastructure/
│   ├── prisma/{prisma.module,prisma.service,prisma.health}.ts
│   ├── redis/{redis.module,redis.health}.ts
│   └── rabbitmq/{rabbitmq.module,rabbitmq.connection,rabbitmq.health}.ts
├── health/{health.module,health.controller}.ts
├── diagnostics/{diagnostics.module,diagnostics.controller,diagnostics.schemas}.ts
└── generated/prisma/               # git-ignored, from `prisma generate`
prisma/schema.prisma
prisma.config.ts
test/
├── setup/containers.global-setup.ts
├── support/create-test-app.ts
├── errors.e2e-spec.ts
├── i18n.e2e-spec.ts
├── health.e2e-spec.ts
├── health-outage.e2e-spec.ts       # dedicated containers, pause/unpause
├── shutdown.e2e-spec.ts            # spawns dist/main.js, signals
├── config.e2e-spec.ts              # spawns dist/main.js with bad env
├── env-example.spec.ts             # .env.example keys == schema keys
└── i18n-catalog.spec.ts            # same keys/placeholders per locale; every code translated and documented
docs/error-codes.md
bruno/                              # bruno.json, environments/local.bru, health/, errors/
.github/workflows/{ci,codeql}.yml
.github/dependabot.yml
.husky/{pre-commit,commit-msg}
commitlint.config.js
Dockerfile, .dockerignore, docker-compose.yml, .env.example
LICENSE, README.md
```

**Structure Decision**: single NestJS service. Cross-cutting HTTP concerns in `src/shared`, external
clients in `src/infrastructure`, one folder per Nest module. Business modules (`src/modules/<name>/`
with `domain/ application/ infrastructure/ http/`) start in feature 001.

## Key Design Notes

- **Error flow**: anything thrown → `ProblemDetailsFilter` → (code, status) from the catalog or the
  framework mapping in research R2 → title/detail via `I18nService` → JSON body + `application/problem+json`.
  `INTERNAL_ERROR` logs the original error with the request id.
- **Validation flow**: `@Body({ schema })` → `ProblemValidationPipe` → `ValidationProblemException(issues, part)`
  → filter translates issues with `translateStandardSchemaIssues` → `errors[]` (research R3).
- **Shutdown** (research R9): `main.ts` owns SIGTERM/SIGINT (`process.once` + draining flag; second signal
  ignored) → watchdog armed → `app.close()`: readiness `shutting_down` for `READINESS_DRAIN_MS` → HTTP server
  stops accepting, in-flight requests finish, idle keep-alive sockets closed → clients closed in
  `onApplicationShutdown` → `process.exit(0)`; the watchdog exits 1 with a log line after `SHUTDOWN_TIMEOUT_MS`.
- **Resilient clients** (research R8): no client throws at boot; RabbitMQ reconnects with backoff; readiness
  reflects each dependency.
- **Request pipeline order** (research R5): helmet → request-id middleware → JSON body parser (limit) →
  Nest (i18n middleware, pino-http, guards, pipes, handler) → `ProblemDetailsFilter`.
- **Diagnostics** module is registered with `ConditionalModule.registerWhen(..., NODE_ENV !== 'production')`
  (routes do not exist in production → 404).
- **Testability**: `configureApp()` is shared by `main.ts` and `createTestApp()`; e2e tests receive the
  container URLs through Vitest `inject()` and import `AppModule` dynamically after setting them;
  process-level tests spawn `node dist/main.js`.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|-----------|------------|-------------------------------------|
| IV: diagnostics POST without idempotency key | Only exercises validation; no side effects; absent in production | Adding idempotency infrastructure here would duplicate feature 002 |
| V: OpenAPI generated from code only in 007 | 000 has no business endpoints worth documenting | Publishing a doc for diagnostics routes only adds noise |
| VI: per-key rate limiting and isolation tests in 001 | They need API keys and merchant data, which start in 001 | IP-only limiting now would be replaced immediately |
| VII: tracing and metrics in 007 | Roadmap groups observability in one feature | Partial instrumentation now would be redone in 007 |
