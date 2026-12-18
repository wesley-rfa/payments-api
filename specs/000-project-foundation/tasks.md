---
description: "Task list for 000-project-foundation"
---

# Tasks: Project Foundation

**Input**: Design documents from `specs/000-project-foundation/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/openapi.yaml, quickstart.md

**Tests**: Required by the constitution (principle VIII): every story ships unit and/or e2e tests.

**Commits**: one commit per task, Conventional Commits; lint, type check, unit and e2e tests pass before each commit
(suites may be empty early on: `passWithNoTests`).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: US1–US6 from spec.md

---

## Phase 1: Setup

- [X] T001 Install runtime dependencies (`@nestjs/config`, `zod`, `@nestjs/i18n`, `@nestjs/terminus`, `nestjs-pino`, `pino`, `pino-http`, `helmet`, `ioredis`, `amqplib`, `@prisma/client`, `@prisma/adapter-pg`) and dev dependencies (`prisma`, `pino-pretty`, `@types/amqplib`, `@testcontainers/postgresql`, `@testcontainers/redis`, `@testcontainers/rabbitmq`); add scripts `typecheck` (`tsc --noEmit`) and `format:check` in package.json; confirm `translateStandardSchemaIssues` and `ConditionalModule` exports exist (research R3, R6)
- [X] T002 Remove the scaffold sample (`src/app.controller.ts`, `src/app.service.ts`, `src/app.controller.spec.ts`, `test/app.e2e-spec.ts`) and git-ignore `src/generated/`
- [X] T003 Replace the two Vitest configs with one `vitest.config.ts` (research R11): projects `unit` and `e2e`, `passWithNoTests`, V8 coverage with an 80% lines threshold over `src/**` (excluding `src/generated/**`, `src/main.ts`); scripts `test` (`--project unit`), `test:e2e` (`--project e2e`), `test:cov` (both, with coverage) in package.json
- [X] T004 Create the e2e harness: test/setup/containers.global-setup.ts (start Postgres 19, Redis 8.12, RabbitMQ 4.4 with Testcontainers; `project.provide()` their URLs; stop in teardown), typed `inject()` keys in test/setup/provided.d.ts, and test/support/create-test-app.ts (sets env from `inject()`, dynamic `AppModule` import, `configureApp`, `init`; exists as a stub until T010)

---

## Phase 2: Foundational (blocking prerequisites)

**⚠️ No user story starts before this phase is complete**

- [X] T005 Implement the environment schema and `validateEnv()` in src/config/env.schema.ts per data-model.md `ConfigurationSetting` (all names, required/secret flags, rules, defaults; empty = missing; `READINESS_DRAIN_MS` < `SHUTDOWN_TIMEOUT_MS`), throwing `ConfigValidationError` that lists every invalid setting without values; unit tests in src/config/env.schema.spec.ts (missing, several invalid at once, empty values, defaults, no value leaked)
- [X] T006 Create `AppConfigService` in src/config/app-config.service.ts, register `ConfigModule.forRoot({ isGlobal: true, validate: validateEnv, ignoreEnvFile in test })` in src/app.module.ts, add `.env.example` (every setting, host ports 5434/6381/5673) and the unit test test/env-example.spec.ts asserting `.env.example` keys equal the schema keys
- [X] T007 [P] Create the error catalog in src/shared/errors/error-codes.ts per data-model.md `ErrorCode` (initial catalog), `AppException` in src/shared/errors/app.exception.ts and `ValidationProblemException` in src/shared/errors/validation-problem.exception.ts
- [X] T008 [P] Add i18n catalogs src/i18n/{en,pt-BR}/errors.json (title and detail for every code in data-model.md `ErrorCode`) and src/i18n/{en,pt-BR}/validation.json (Zod issue codes `invalid_type`, `too_small.*`, `too_big.*`, `invalid_format.*`, `unrecognized_keys`), typed keys in src/i18n/translations.ts; register `I18nModule` (research R4) in src/app.module.ts; add the `assets` entry in nest-cli.json
- [X] T009 Add the request-id middleware in src/shared/http/request-id.middleware.ts per data-model.md `ProblemDetails.requestId` and FR-013 (valid client value reused, otherwise UUID; `req.id`; response header) with unit tests, and configure nestjs-pino in src/shared/logging/logger.module.ts with `forRootAsync` (research R5: `genReqId: req => req.id`, redaction, JSON, pretty only with `LOG_PRETTY`)
- [X] T010 Create `configureApp(app)` in src/app.setup.ts (helmet and request-id via `app.use` first, then `useBodyParser('json', { limit: BODY_LIMIT_KB })`, URI versioning) and rewrite src/main.ts: `NestFactory.create(AppModule, { abortOnError: false, bufferLogs: true, bodyParser: false })`, Pino logger, listen on `PORT` and `0.0.0.0`; complete test/support/create-test-app.ts to use `configureApp`

**Checkpoint**: the app boots with validated config, i18n and logging; e2e harness ready

---

## Phase 3: User Story 1 - Run the whole stack with one command (P1) 🎯 MVP

**Goal**: `docker compose up -d` brings up API + Postgres + Redis + RabbitMQ on the fixed ports

**Independent Test**: fresh clone → `cp .env.example .env && docker compose up -d --build` → `curl localhost:3100/health/ready` is ready

- [X] T011 [US1] Add Prisma (research R7): prisma/schema.prisma (`prisma-client` generator, ESM output to src/generated/prisma, postgresql), prisma.config.ts (`process.env.DATABASE_URL ?? ''`, guarded `.env` load), `postinstall` and `prisma:generate` scripts, `PrismaService` (adapter-pg, no connect at boot, `$disconnect` in `onApplicationShutdown`) and `PrismaModule` in src/infrastructure/prisma/, registered in src/app.module.ts
- [X] T012 [US1] Add the Redis module in src/infrastructure/redis/redis.module.ts (ioredis from `REDIS_URL`, reconnect strategy, `enableOfflineQueue: false`, error listener, `quit` in `onApplicationShutdown`) and register it in src/app.module.ts
- [X] T013 [US1] Add `RabbitMqConnection` in src/infrastructure/rabbitmq/rabbitmq.connection.ts and src/infrastructure/rabbitmq/rabbitmq.module.ts (research R8: amqplib built-in recovery with capped exponential backoff, `connect`/`disconnect`/`error` listeners, `isConnected()`, close in `onApplicationShutdown`) with unit tests for state tracking; register in src/app.module.ts
- [X] T014 [US1] Add `GET /health/live` (VERSION_NEUTRAL) in src/health/health.controller.ts and src/health/health.module.ts; e2e test in test/health.e2e-spec.ts (200 `{status:"ok"}`, `X-Request-Id` present)
- [X] T015 [US1] Add the multi-stage Dockerfile and .dockerignore (research R14: build stage with Prisma CLI, runtime `npm ci --omit=dev --ignore-scripts`, generated client and i18n assets copied, non-root `node`, HEALTHCHECK on /health/live)
- [X] T016 [US1] Add docker-compose.yml (research R14): postgres:19-alpine 5434, redis:8.12-alpine 6381, rabbitmq:4.4-management-alpine 5673/15673, healthchecks, `migrate` service on the build target, `api` on 3100 with in-network URLs in `environment:`; verify `docker compose up -d --build`, `/health/live`, and `docker compose down` manually

**Checkpoint**: US1 works on its own

---

## Phase 4: User Story 2 - Refuse to start with bad configuration (P1)

**Goal**: invalid or missing settings stop the process before it accepts requests, with one clear message

**Independent Test**: start the built app with one setting missing and one invalid → exit 1, both named, no values

- [X] T017 [US2] In src/main.ts catch `ConfigValidationError` from `NestFactory.create`, print its message once to stderr and `process.exit(1)` (no Nest stack trace, no abort)
- [X] T018 [US2] Add test/config.e2e-spec.ts that builds once and spawns `node dist/main.js` with an explicit env and a temporary `cwd`: missing `DATABASE_URL` + `PORT=abc` → exit 1, both names in stderr; a secret value in another invalid setting is not printed; all required settings empty (empty config) → all three listed

**Checkpoint**: US2 works on its own

---

## Phase 5: User Story 3 - Consistent, localized errors under a versioned API (P2)

**Goal**: every error is Problem Details with a catalog code; messages in en/pt-BR; business routes under /v1

**Independent Test**: unknown route and invalid diagnostic payload, with and without `Accept-Language: pt-BR` → same structure and codes, translated text

- [X] T019 [US3] Implement the core `ProblemDetailsFilter` in src/shared/errors/problem-details.filter.ts and builder in src/shared/errors/problem-details.ts per data-model.md `ProblemDetails` (all fields): `AppException` → catalog code, unknown errors → `INTERNAL_ERROR` logged with request id and stack; `application/problem+json`; translated `title`/`detail`; register as `APP_FILTER`; unit tests in src/shared/errors/problem-details.filter.spec.ts
- [X] T020 [US3] Add framework mappings to the filter (research R2): route 404 → `ROUTE_NOT_FOUND`, `entity.parse.failed` → `MALFORMED_REQUEST`, `entity.too.large` → `PAYLOAD_TOO_LARGE`, other `HttpException` statuses → generic catalog codes; locale fallback for errors raised before the i18n middleware in src/shared/errors/locale.ts; unit tests
- [X] T021 [US3] Implement `ProblemValidationPipe` in src/shared/validation/problem-validation.pipe.ts (research R3 including path rules) producing data-model.md `FieldError` entries (`path`, `code`, translated `message`) through the filter; register as `APP_PIPE`; unit tests in src/shared/validation/problem-validation.pipe.spec.ts
- [X] T022 [US3] Add the diagnostics module in src/diagnostics/ per contracts/openapi.yaml (`POST /v1/diagnostics/validation`, `GET /v1/diagnostics/slow` with `touchDependencies`, `GET /v1/diagnostics/failure`; schemas in diagnostics.schemas.ts), registered with `ConditionalModule.registerWhen(NODE_ENV !== 'production')`
- [X] T023 [US3] Add e2e tests in test/errors.e2e-spec.ts: unknown route (versioned, unversioned, unsupported method on an existing path) → 404 `ROUTE_NOT_FOUND`; validation → 400 `VALIDATION_FAILED` with `errors[]` (nested path, unknown key); malformed JSON → 400 `MALFORMED_REQUEST`; body over limit → 413 `PAYLOAD_TOO_LARGE`; failure route → 500 `INTERNAL_ERROR` without internals and the error logged with the same request id; `application/problem+json`; `X-Request-Id` echoed when valid, replaced when invalid, present on body-parser errors; security headers present; diagnostics routes → 404 when the app runs with `NODE_ENV=production`
- [X] T024 [US3] Add e2e tests in test/i18n.e2e-spec.ts: for 404, 400 validation, 400 malformed, 413 and 500, `pt-BR` gives Portuguese `title`/`detail`/field messages with the same `code`; `fr;q=0.9, pt-BR;q=0.8` → Portuguese; unsupported and malformed headers → English; `Content-Language` set
- [X] T025 [P] [US3] Add the catalog test test/i18n-catalog.spec.ts (same keys and placeholders in every locale; every code in src/shared/errors/error-codes.ts has title/detail in every locale and a section in docs/error-codes.md) and write docs/error-codes.md

**Checkpoint**: US3 works on its own

---

## Phase 6: User Story 4 - Health checks and graceful shutdown (P2)

**Goal**: separate liveness/readiness; draining shutdown within the timeout

**Independent Test**: pause a dependency → readiness 503 naming it, liveness 200; SIGTERM during 20 slow requests → all complete, exit 0

- [X] T026 [US4] Add health indicators src/infrastructure/prisma/prisma.health.ts (`database`), src/infrastructure/redis/redis.health.ts (`cache`), src/infrastructure/rabbitmq/rabbitmq.health.ts (`broker`) (1 s timeout, no connection strings in messages) and `GET /health/ready` per data-model.md `HealthReport` in src/health/health.controller.ts; `TerminusModule.forRoot` with `gracefulShutdownTimeoutMs` from `READINESS_DRAIN_MS` (async registration, or a value read through the validated config); extend test/health.e2e-spec.ts (ready with all up)
- [X] T027 [US4] Implement shutdown in src/main.ts (research R9): `process.once` for SIGTERM/SIGINT with a draining flag, watchdog (`SHUTDOWN_TIMEOUT_MS`, log "forced shutdown", exit 1), `app.close()`, `process.exit(0)` (idle keep-alive sockets are closed by Node during `server.close()`; an explicit sweeper was removed after it raced with reused connections); no `enableShutdownHooks()` for these signals
- [X] T028 [US4] Add test/health-outage.e2e-spec.ts with dedicated Postgres/Redis/RabbitMQ containers: pause Redis → readiness 503 with `cache` down within 10 s, liveness 200, unpause → ready within 10 s; same for RabbitMQ (`broker`); app started while Postgres is paused → process keeps running, readiness 503, ready after unpause
- [X] T029 [US4] Add test/shutdown.e2e-spec.ts spawning `node dist/main.js`: 20 concurrent `GET /v1/diagnostics/slow?ms=1500&touchDependencies=true`, SIGTERM after they start → all 20 answer 200, new connections refused, exit code 0; a second SIGTERM during draining is ignored (still exit 0); with `SHUTDOWN_TIMEOUT_MS` shorter than an in-flight request → "forced shutdown" logged and exit 1

**Checkpoint**: US4 works on its own

---

## Phase 7: User Story 5 - Quality gates locally and on every pull request (P3)

**Goal**: bad commits blocked locally; every PR runs the full check suite

**Independent Test**: a commit with a lint error and a commit with message `fixed stuff` are rejected; a PR shows all checks

- [X] T030 [P] [US5] Add husky (`prepare` script), .husky/pre-commit (`npx lint-staged && npm run typecheck && npm test`), .husky/commit-msg (`npx --no -- commitlint --edit "$1"`), lint-staged config in package.json and commitlint.config.js (config-conventional); verify both rejections manually
- [X] T031 [P] [US5] Add .github/workflows/ci.yml (research R13, R14): `quality` (lint, typecheck, format check), `test` (`npm run test:cov` on the runner's Docker), `docker` (build image, run it, assert `whoami` is `node` and `/health/live` answers); Node from .nvmrc; npm cache
- [X] T032 [P] [US5] Add .github/workflows/codeql.yml (javascript-typescript, on PR and weekly) and .github/dependabot.yml (weekly: npm, github-actions, docker)

**Checkpoint**: US5 works on its own

---

## Phase 8: User Story 6 - A repository that explains itself (P3)

**Goal**: README, license and request collection good enough for a recruiter in 10 minutes

**Independent Test**: following only the README, send a first request with the Bruno collection

- [X] T033 [P] [US6] Add the Bruno collection in bruno/ (bruno.json, environments/local.bru with `baseUrl=http://localhost:3100`, health/live.bru, health/ready.bru, errors/route-not-found.bru, errors/validation-en.bru, errors/validation-pt-br.bru)
- [X] T034 [P] [US6] Add LICENSE (MIT, 2026, Wesley Araujo)
- [X] T035 [US6] Rewrite README.md: simulation notice, CI badge, roadmap, Mermaid architecture diagram, run/test/stop commands, error contract summary with link to docs/error-codes.md, links to specs/, docs/decisions.md, bruno/, license

---

## Phase 9: Polish & cross-cutting

- [X] T036 Record decisions in docs/decisions.md (Zod validation, Problem Details filter + custom validation pipe, request-id before body parser, nestjs-pino, ioredis/amqplib with reconnect, shutdown owned by main.ts, Vitest projects + Testcontainers, Express kept, ports 5434/6381, constitution deviations IV/V/VI/VII) and update specs/README.md status
- [X] T037 Run quickstart.md end to end and verify the criteria without automated tests: SC-001 (time `docker compose up` to ready), SC-007 (CI duration on the PR), SC-008 (README → first request); confirm `npm run test:cov` meets the threshold; fix anything that diverges

---

## Dependencies & Execution Order

- Setup (T001–T004) → Foundational (T005–T010) → user stories.
- US1 (T011–T016) is sequential (each registers in `app.module.ts`); needed by US4.
- US2 depends only on Foundational.
- US3: T019 → T020 → T021 → T022 → T023/T024; T025 in parallel after T020.
- US4 depends on US1 and on T022 (`slow` route).
- US5 and US6 touch separate files; Polish last.

## Parallel Opportunities

- T007 ‖ T008; T025 ‖ T023/T024; T030 ‖ T031 ‖ T032; T033 ‖ T034.

## Implementation Strategy

1. Setup + Foundational, then US1 → a runnable stack (MVP).
2. US2, US3, US4 → the runtime contract every later feature reuses.
3. US5, US6 → gates and showcase.
4. Polish, then PR.
