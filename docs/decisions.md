# Technical decisions

One entry per relevant decision: context, decision, alternatives, consequence. Newest at the bottom.

---

## 001 — Spec Kit as the development workflow

- **Context:** The project is built in long unattended sessions and must be explainable in interviews.
- **Decision:** Use GitHub Spec Kit with the Claude integration. Commands are skills: `/speckit-constitution`, `/speckit-specify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement` (plus clarify/analyze).
- **Alternatives:** Free-form development; ad-hoc ADRs only.
- **Consequence:** Every feature lives in `specs/NNN-name/` with spec, plan and tasks. No code without a spec.

## 002 — NestJS 12 official scaffold (ESM, Vitest, oxlint)

- **Context:** We want the latest NestJS. The NestJS 12 CLI generates an ESM project with Vitest and oxlint, not Jest and ESLint.
- **Decision:** Keep the defaults of the official scaffold (`@nestjs/cli` 12.0.15, `@nestjs/core` 12.7.2, TypeScript 6, Vitest 4, oxlint). Initial instructions mentioned Jest; Vitest replaces it.
- **Alternatives:** Force Jest + ESLint (extra config work, goes against the framework default).
- **Consequence:** Imports use `.js` extensions (ESM). Tests run with `npm test` / `npm run test:e2e`.
- **Exception noted:** The scaffold was created before the `000-project-foundation` spec, at the owner's explicit request. Everything else in the foundation goes through the spec.

## 003 — Removed `@nestjs/observe` and `@nestjs/mau`

- **Context:** The NestJS 12 scaffold wires up `@nestjs/observe` (hosted observability SaaS) and `@nestjs/mau` (hosted deploy), both needing an account and keys.
- **Decision:** Remove both. Observability will use vendor-neutral OpenTelemetry + Prometheus (feature 007).
- **Alternatives:** Keep Observe with a free account.
- **Consequence:** No external account needed to run the project; a reviewer can run everything locally. The `deploy` script was removed.

## 004 — Node 26 LTS

- **Context:** Node 22 was installed locally; its bundled npm (11.5.2) crashed while installing the NestJS 12 dependency tree (`Cannot read properties of null (reading 'edgesOut')`).
- **Decision:** Use Node 26 LTS (current Active LTS), pinned in `.nvmrc` and `engines` (`>=26`).
- **Alternatives:** Node 24 (maintenance LTS); stay on 22 and upgrade npm.
- **Consequence:** Run `nvm use` before working. CI must use Node 26.

## 005 — Latest stable infrastructure versions

- **Context:** Owner asked for the latest versions.
- **Decision:** PostgreSQL 19, Redis 8.12, RabbitMQ 4.4. ORM stays open for the plan, but Prisma 8 is excluded because its npm `latest` tag currently points to a release candidate (`8.0.0-rc.45`); if Prisma is chosen, use 7.10.x.
- **Alternatives:** PostgreSQL 16 (original plan).
- **Consequence:** Docker images pinned to major/minor tags in `docker-compose.yml` (feature 000).

## 006 — API port 3100

- **Context:** Another project runs in parallel on port 3000.
- **Decision:** Default `PORT` is 3100 (default in the validated environment schema, `src/config/env.schema.ts`).
- **Consequence:** Matches the fixed ports in `CLAUDE.md`.

## 007 — Direction for git hooks, i18n and error format (detailed in 000 plan)

- **Context:** Owner asked for a pre-commit hook and i18n.
- **Decision:**
  - Hooks with husky + lint-staged + commitlint. `pre-commit`: lint-staged, typecheck, unit tests. `commit-msg`: Conventional Commits. E2E tests stay out of the hook (need Docker, slow) and run in CI and before each agent commit.
  - i18n with `@nestjs/i18n` (first-party, see 009), `en` default + `pt-BR`, via `Accept-Language`.
  - Errors follow RFC 9457 Problem Details with a stable English `code`; only the human-readable fields (`title`, `detail`, field messages) are translated.
- **Alternatives:** simple-git-hooks / lefthook; translating error codes (bad: breaks client integrations).
- **Consequence:** Clients integrate on `code`, never on translated text.

## 008 — Prisma 7 as the ORM

- **Context:** The plan left Prisma vs TypeORM open. Owner chose Prisma.
- **Decision:** Prisma 7.10 (stable) with the `prisma-client` generator (ESM output), the `@prisma/adapter-pg` driver adapter and `prisma migrate` for migrations. Wrapped in a `PrismaService` provider (NestJS has no first-party Prisma module).
- **Alternatives:** TypeORM 1.x (has the first-party `@nestjs/typeorm`); Drizzle (`@nestjs/drizzle`); Prisma 8 (still a release candidate).
- **Consequence:**
  - Typed queries generated from `schema.prisma`; migrations are versioned SQL files.
  - Row locks (`SELECT ... FOR UPDATE`, `SKIP LOCKED`) are not in the Prisma query API: they are written with `$queryRaw` inside `$transaction`. This is expected and is a good interview talking point.
  - The installed `nestjs-data` agent skill covers TypeORM/Drizzle only, so Prisma patterns come from Prisma docs.

## 009 — First-party NestJS packages vs hand-written patterns

- **Context:** NestJS 12 ships first-party `@nestjs/i18n`, `@nestjs/idempotency`, `@nestjs/outbox` and `@nestjs/webhooks` (all 1.0.0). The core of this portfolio is showing that I understand idempotency, outbox and webhook delivery.
- **Decision:**
  - i18n: use first-party `@nestjs/i18n` (not the core of the project; replaces the community `nestjs-i18n`).
  - Idempotency, outbox and webhooks: **implement by hand** on Prisma, Redis and RabbitMQ, so the mechanics are visible and testable. The README mentions the first-party packages as what to evaluate in a real production system.
- **Alternatives:** Use the first-party packages for everything (less code, but hides exactly what interviewers ask about).
- **Consequence:** More code to write and test in features 002, 004 and 005; each must be explainable without AI.

## 010 — Zod for environment and request validation

- **Context:** The app must refuse to start with bad configuration, and requests need validation with field-level errors.
- **Decision:** One library, Zod 4, for both. The environment is checked once at startup (`src/config/env.schema.ts`). Request bodies, queries and params use NestJS 12's Standard Schema support (`@Body({ schema })`). An empty variable counts as missing.
- **Alternatives:** `class-validator` with DTO classes (more boilerplate, decorators); Joi for the environment (a second library).
- **Consequence:** Startup errors list every bad setting by name and reason, never its value, so secrets cannot leak into logs. Schemas are plain values that can be shared and tested without Nest.

## 011 — One Problem Details filter and our own validation pipe

- **Context:** Every error must have the same shape (RFC 9457), a stable `code` and text in the client's language.
- **Decision:**
  - A global exception filter maps every error to a catalog code: application errors (`AppException`), Nest's route 404, body-parser errors (bad JSON, body too large), any other HTTP status, and unexpected errors (`INTERNAL_ERROR`, logged with the stack, never returned).
  - The filter reads `Accept-Language` itself, because body-parser errors happen before the i18n middleware.
  - A small pipe extends Nest's Standard Schema pipe only to remember which part of the request failed (`body`, `query`, `params`). The filter turns each issue into `{ path, code, message }`, translating by issue code (`validation.too_small.string`, ...).
- **Alternatives:** `I18nStandardSchemaValidationPipe` (returns a flat list of strings, so path and code are lost); `translateStandardSchemaIssues` (only translates for the request's current locale and skips issues about the whole body).
- **Consequence:** Codes come from one catalog. A test checks that every code has English and Portuguese text and a section in `docs/error-codes.md`, so the three never drift apart.

## 012 — Request id before the body parser

- **Context:** Requests rejected while parsing the body (bad JSON, too large) must still carry an `X-Request-Id`.
- **Decision:** The app is created with `bodyParser: false`. `configureApp()` registers, in order: helmet, the request-id middleware, then the JSON parser with the size limit. A client id is reused only if it is 1–128 safe characters, otherwise a UUID is generated. The same function is used by `main.ts` and the e2e tests.
- **Alternatives:** Nest module middleware (runs after the body parser, too late); trusting any client value (log injection risk).
- **Consequence:** Every response, including parser errors, has an id that also appears in the logs. Requests rejected by the body parser never reach the HTTP logger, so the error filter logs them itself (with the id and the code).

## 013 — Structured logs with nestjs-pino

- **Context:** Logs must be machine-readable and correlated by request.
- **Decision:** `nestjs-pino` (JSON lines; `LOG_PRETTY=true` for local reading). The request id assigned by our middleware is reused as pino's request id. Authorization, cookie and API key headers are redacted.
- **Alternatives:** Nest's built-in logger (text, no request context); winston.
- **Consequence:** Feature 007 can add trace ids to the same log lines.

## 014 — Resilient Redis and RabbitMQ clients

- **Context:** The API must start and stay alive while a dependency is down, and report it in readiness.
- **Decision:**
  - Redis with `ioredis`: reconnects forever (200 ms steps up to 5 s), offline queue disabled so commands fail fast while disconnected, a 2 s command timeout and TCP keep-alive for connections that are open but silent, each distinct error logged once.
  - RabbitMQ with `amqplib` 2's built-in recovery: exponential backoff with jitter (200 ms up to 10 s), the app does not wait for the first connection, and an `error` listener is always attached (without one an error event crashes Node).
  - The broker readiness check opens and closes a channel, because a frozen broker keeps the TCP connection open and the connection state alone would still say "up".
  - Prisma connects lazily, so a database down at boot does not stop the process. Queries time out after 10 s and sockets use TCP keep-alive, so a frozen database cannot hold pool connections forever.
- **Alternatives:** `@nestjs/microservices` RabbitMQ transport (built for request/response and event patterns, less control over connections); waiting for every dependency at boot (a down dependency would crash-loop the container).
- **Consequence:** E2E tests pause real containers and check that readiness goes to 503 and back within 10 seconds.

## 015 — Graceful shutdown owned by main.ts

- **Context:** On deploy, in-flight requests must finish and the orchestrator must stop sending traffic first.
- **Decision:** `src/shutdown.ts` listens to SIGTERM and SIGINT itself instead of `enableShutdownHooks()`. On the first signal it starts a watchdog (`SHUTDOWN_TIMEOUT_MS`, logs "forced shutdown" and exits 1), calls `app.close(signal)` and exits 0. Inside `close()`: Terminus answers readiness `shutting_down` for `READINESS_DRAIN_MS` (SIGTERM only), the HTTP server stops accepting and lets in-flight requests finish (Node closes idle keep-alive sockets on its own), then Prisma, Redis and RabbitMQ disconnect. Later signals are ignored.
- **Alternatives:** `enableShutdownHooks()` (removes its handler after the first signal, so a second Ctrl+C kills the process mid-drain, and the exit code is 143, not 0).
- **Consequence:** An e2e test spawns the real process, sends SIGTERM during 20 slow requests and checks that all 20 succeed and the exit code is 0.

## 016 — Vitest projects and Testcontainers

- **Context:** The constitution requires e2e tests against real Postgres, Redis and RabbitMQ.
- **Decision:** One Vitest config with two projects, `unit` and `e2e`. The e2e global setup starts the three containers once per run (Testcontainers) and builds `dist/` at the same time for the tests that spawn the real process. Tests that pause containers start their own. Coverage threshold: 80% of lines.
- **Alternatives:** Depending on `docker compose up` before tests (state leaks between runs, port clashes); mocking the clients in e2e (proves nothing about real behavior).
- **Consequence:** `npm run test:e2e` only needs Docker. It runs the same way on a laptop and in CI.

## 017 — Express adapter kept

- **Context:** NestJS 12 documents `NodeAdapter` as the fastest HTTP adapter.
- **Decision:** Keep `@nestjs/platform-express`, the scaffold default.
- **Alternatives:** `NodeAdapter` or Fastify.
- **Consequence:** helmet, body-parser error types and `closeIdleConnections()` work as documented. Changing adapter can be measured later with the k6 tests in feature 008.

## 018 — Local ports 5434 and 6381

- **Context:** Another local project already uses 5433 (Postgres) and 6380 (Redis).
- **Decision:** Host ports: API 3100, Postgres 5434, Redis 6381, RabbitMQ 5673 and 15673 (management UI). Inside Docker the services keep their default ports.
- **Consequence:** The stack runs next to other projects without conflicts. E2E tests use random ports and are not affected.

## 019 — Constitution deviations in feature 000

- **Context:** Some constitution principles cannot be fully met before business features exist.
- **Decision:**
  - **IV (idempotency):** `POST /v1/diagnostics/validation` has no idempotency key. It has no side effects and does not exist in production.
  - **V (API):** `/v1`, Problem Details, catalog codes and `en`/`pt-BR` are done. The OpenAPI document generated from code arrives in 007; `contracts/openapi.yaml` is a design artifact.
  - **VI (security):** helmet, body limit, safe env errors and log redaction are done. Per-key rate limiting and tenant isolation tests start in 001, with the first merchant data.
  - **VII (observability):** structured logs, request id, health checks and graceful shutdown are done. Tracing and metrics arrive in 007.
- **Consequence:** Each deviation has a scheduled feature, and the plan's Complexity Tracking table lists the same items.
