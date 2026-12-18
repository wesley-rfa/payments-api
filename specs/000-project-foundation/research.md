# Research: Project Foundation

All Technical Context items are resolved below. Versions were checked on npm and Docker Hub on 2026-12-18.

## R1. Validation library: Zod with Standard Schema instead of class-validator

- **Decision**: Validate request input with Zod 4 schemas through `@Body({ schema })` / `@Query({ schema })`, the Standard Schema support built into NestJS 12.
- **Rationale**: Same library as the env validation (one validation language), types inferred from schemas (no DTO classes duplicated as types), no `@IsOptional()`-lets-`null` trap, and `@nestjs/swagger` converts Zod 4.2+ schemas to OpenAPI with no decorators. `@nestjs/i18n` translates Zod issues by issue code.
- **Alternatives considered**: class-validator + class-transformer (initial plan text; more decorators, reflection metadata, known `null` pitfalls).

## R2. Error format: one global Problem Details filter

- **Decision**: A global `ProblemDetailsFilter` (registered as `APP_FILTER`) turns every thrown error into RFC 9457 Problem Details with `Content-Type: application/problem+json`. Domain and application code throw an `AppException(code, params?)`; the filter looks the code up in the error catalog, translates `title` and `detail` with `I18nService`, and adds `code`, `requestId`, `instance`.
- **Framework errors** are mapped: Nest's route 404 → `ROUTE_NOT_FOUND`; body-parser JSON syntax error (400, `type: entity.parse.failed`) → `MALFORMED_REQUEST`; 413 (`entity.too.large`) → `PAYLOAD_TOO_LARGE`; validation → `VALIDATION_FAILED` with `errors[]`; any other `HttpException` → a generic code for its status; anything else → `INTERNAL_ERROR` (logged with stack and request id, never returned).
- **Errors raised before Nest's module middleware** (body parser): the request id comes from the app-level request-id middleware (R5), and the locale may not be resolved yet, so the filter resolves it itself when `I18nContext` has none: it matches `Accept-Language` with `I18nService.matchLocale()` (ordered by `q`) and translates with an explicit `locale`. Implementation starts with a spike test proving body-parser errors reach the filter.
- **Rationale**: One place owns the error contract; translation happens at the edge, so codes stay untranslated by construction. Both `title` and `detail` are translated; `code` never is.
- **Alternatives considered**: translating in each service (`t()` at throw time, as the i18n docs show) — rejected because services would carry text concerns and codes could drift from messages.

## R3. Validation errors with field details and translation

- **Decision**: A custom `ProblemValidationPipe` (registered as `APP_PIPE`) validates parameters that declare a `schema`, using the schema's Standard Schema `validate`. On failure it throws a `ValidationProblemException` carrying the raw issues and the request part (`body`, `query`, `params`). The filter translates each issue with `I18nService` for the response locale, trying catalog keys `validation.<code>.<format>`, `validation.<code>.<origin>`, `validation.<code>`, then `validation.custom`, with the issue's primitive fields as placeholders and `count` (from `minimum`/`maximum`) for plural forms, and returns `errors: [{ path, code, message }]`. (Implementation note: `translateStandardSchemaIssues` was the first choice, but it only translates for the request's current locale and leaves issues about the whole input untranslated, so the planned fallback, mapping issue codes to keys in our own code, was used.)
- **Path rules**: `<part>.<segments joined by .>` (array indices included: `body.items.0`); issues with an empty path use the part alone (`body`); `unrecognized_keys` produces one entry per key (`body.<key>`).
- **Rationale**: `I18nStandardSchemaValidationPipe` produces a flat array of strings, which loses the path and code the contract requires (FR-009).
- **Alternatives considered**: `I18nStandardSchemaValidationPipe` as-is (loses structure); mapping Zod issue codes to keys by hand (fallback if the translator misbehaves).

## R4. Internationalization: `@nestjs/i18n` 1.0

- **Decision**: `I18nModule.forRoot` with `defaultLocale: 'en'`, `supportedLocales: ['en', 'pt-BR']`, `JsonI18nLoader` over `src/i18n/<locale>/{errors,validation}.json` (copied to `dist` via `nest-cli.json` assets), resolver `AcceptLanguageLocaleResolver` only, `missingKey: 'throw'` outside production and `'fallback'` in production. Catalog keys typed through `I18nTypes`.
- **Rationale**: First-party, request-scoped locale through AsyncLocalStorage, proper `q`-value parsing and region matching (`pt` → `pt-BR` via fallbacks), sets `Content-Language` and `Vary`. A catalog test (same keys and placeholders in every locale) enforces SC-003.
- **Alternatives considered**: community `nestjs-i18n` (superseded by the first-party package).

## R5. Request identifier and structured logs

- **Decision**: A tiny request-id middleware registered with `app.use()` in `configureApp()` **before** the body parser (app created with `bodyParser: false`, then `app.useBodyParser('json', { limit })`): it reuses a valid `X-Request-Id` (`^[A-Za-z0-9._-]{1,128}$`) or generates a UUID v4, stores it on `req.id` and sets the response header. `nestjs-pino` 5.3 (`pino` 10, `pino-http` 11) is configured with `LoggerModule.forRootAsync` (values from `ConfigService`), `genReqId: (req) => req.id`, JSON to stdout (`pino-pretty` only with `LOG_PRETTY=true`), redaction of `authorization`, `cookie`, `x-api-key`. `helmet()` is also registered with `app.use()` first, so every response, including body-parser errors, has security headers.
- **Rationale**: Request-scoped logger with automatic request/response logs; the same id ties every error response, including those raised before Nest routing, to the log line (FR-012, FR-013, FR-019).
- **Alternatives considered**: relying on `pino-http`'s `genReqId` alone (runs as module middleware, after the body parser, so malformed/oversized bodies would get no id); Nest 12 `ConsoleLogger({ json: true })` (no request-scoped context); NestJS Observe (hosted, removed in decision 003).

## R6. Configuration validation

- **Decision**: `ConfigModule.forRoot({ isGlobal: true, validate, ignoreEnvFile: NODE_ENV === 'test' })` where `validate` runs a Zod schema with `safeParse` and, on failure, throws one `ConfigValidationError` listing every invalid variable name and reason (never the value). An empty value counts as missing. Typed access through `AppConfigService`. Settings: see data-model.md `ConfigurationSetting`.
- **Startup**: `NestFactory.create(AppModule, { abortOnError: false, bufferLogs: true, bodyParser: false })` inside try/catch in `main.ts`; a `ConfigValidationError` prints its message once to stderr and exits with status 1 (the default `abortOnError: true` would call `process.abort()`, exit 134).
- **No import-time env reads**: module options that depend on settings use `forRootAsync({ inject: [ConfigService] })`; the diagnostics module is registered with `ConditionalModule.registerWhen(DiagnosticsModule, (env) => env.NODE_ENV !== 'production')`, which evaluates after `.env` is loaded.
- **Rationale**: FR-004/FR-005; a production flag that lives only in `.env` must still hide diagnostics.

## R7. Persistence client: Prisma 7.10

- **Decision**: `prisma` (dev) and `@prisma/client` 7.10.x, `prisma-client` generator with ESM output into `src/generated/prisma` (git-ignored), `@prisma/adapter-pg`, `prisma.config.ts` with `datasource.url: process.env.DATABASE_URL ?? ''` (and `process.loadEnvFile()` guarded by a file-exists check, since Prisma 7 does not load `.env` itself), so `prisma generate` works on a fresh clone, in CI and in the Docker build without a database URL. Verified: Prisma 7.10 generates a client from a schema with no models. `PrismaService` extends the generated client with the pg adapter; it does not connect at boot (the adapter connects on first query) and disconnects in `onApplicationShutdown`. No models yet.
- **Scripts**: `postinstall: prisma generate` for developers; the Docker runtime stage installs with `--ignore-scripts` and copies the generated client from the build stage.
- **Rationale**: Decision 008.

## R8. Cache and broker clients, resilient to dependency outages

- **Decision**: `ioredis` 6 for Redis (built-in reconnect with `retryStrategy`; `lazyConnect: false` but `enableOfflineQueue: false` so commands fail fast while down) and `amqplib` 2 for RabbitMQ wrapped in a small `RabbitMqConnection` provider. amqplib 2 has built-in connection recovery (`connect(url, { recovery })`: exponential backoff with jitter, `waitForConnect: false` so boot does not wait); the provider uses it (200 ms → 10 s cap, unlimited retries), tracks `connect`/`disconnect` events, always listens to `error`, and exposes `isConnected()`. Nothing throws at boot when a dependency is down: the app starts, readiness reports the dependency as down, and it recovers when the dependency comes back (spec edge case 1, SC-005). All clients close in `onApplicationShutdown`.
- **Rationale**: Readiness must check all three dependencies (FR-017); an unhandled `error` event would crash the process; hand-written messaging is a constitution requirement.
- **Alternatives considered**: `@nestjs/microservices` RMQ transport (hides acks and topology); `amqp-connection-manager` (would hide the reconnect logic 004 needs to reason about).

## R9. Health checks and graceful shutdown

- **Decision**: `@nestjs/terminus` 12.2. `GET /health/live` returns `{ status: 'ok' }` without touching dependencies; `GET /health/ready` runs three custom indicators (`HealthIndicatorService.check(key).attempt(...).withTimeout('1s')`): `database` (`SELECT 1`), `cache` (`PING`), `broker` (`isConnected()`). Both controllers are `VERSION_NEUTRAL`.
- **Shutdown is owned by `main.ts`, not by `enableShutdownHooks()`** (Nest's handler removes itself on the first signal, so a second signal kills the process, and it re-raises the signal so the exit is 143, not 0). `main.ts` registers `process.once('SIGTERM'|'SIGINT')` with a `draining` flag that ignores further signals, starts a watchdog (`SHUTDOWN_TIMEOUT_MS`) that logs "forced shutdown" and exits 1, then `await app.close()` and `process.exit(0)`.
- **What `app.close()` does, in Nest's order**: `onModuleDestroy` → `beforeApplicationShutdown` (terminus marks readiness `shutting_down` and waits `READINESS_DRAIN_MS`, default 1000, so the orchestrator stops routing) → HTTP server `close()` (stop accepting; in-flight requests finish) (Node 19+ closes idle keep-alive sockets as part of `server.close()`, so they do not hold it open) → `onApplicationShutdown` (Prisma, Redis, RabbitMQ close here, after in-flight requests, never in `onModuleDestroy`). `READINESS_DRAIN_MS` must be smaller than `SHUTDOWN_TIMEOUT_MS` (validated).
- **Rationale**: FR-016–FR-018, SC-004, SC-005, spec edge case "a stop signal arrives twice".

## R10. HTTP adapter, versioning, limits and security headers

- **Decision**: Keep the Express adapter (default; mature middleware ecosystem for helmet and body parsing). URI versioning (`app.enableVersioning({ type: VersioningType.URI })`); business controllers declare `version: '1'`; operational controllers are `VERSION_NEUTRAL`. Body parser configured with `BODY_LIMIT_KB`. `helmet()` for security headers. All of this lives in `configureApp(app)` (`src/app.setup.ts`), called by `main.ts` and by e2e tests so tests exercise the real setup.
- **Alternatives considered**: `NodeAdapter` (faster per Nest's benchmarks, but the gain is irrelevant for this project and helmet/body-limit behavior is better documented on Express; can be revisited in 008 with k6 numbers).

## R11. Tests: Vitest projects and Testcontainers

- **Decision**: One `vitest.config.ts` with two projects: `unit` (`src/**/*.spec.ts`, `test/**/*.spec.ts`) and `e2e` (`test/**/*.e2e-spec.ts`, `globalSetup` that starts Postgres 19, Redis 8.12 and RabbitMQ 4.4 with `@testcontainers/*` 12.2 and passes their URLs to test files with `project.provide()` / `inject()`; containers are stopped in teardown). Scripts always name the project: `npm test` = `vitest run --project unit`, `npm run test:e2e` = `vitest run --project e2e`, `npm run test:cov` = both with V8 coverage and an 80% lines threshold. `passWithNoTests` while suites are being built.
- **Outage tests** start dedicated containers inside the spec file and simulate the outage with `container.pause()` / `unpause()` (stopping a container changes its mapped port).
- **Process-level tests** (config failure, signals) spawn `node dist/main.js` with an explicit env, `cwd` in a temporary directory (so no local `.env` leaks in), against the shared containers.
- **Rationale**: Coverage measured over everything the tests exercise; e2e never depends on a manually started stack.

## R12. Local quality gates

- **Decision**: `husky` 9, `lint-staged` 17 (oxlint + Prettier on staged `*.ts`, Prettier on `*.{json,md,yml}`), `@commitlint/cli` + `config-conventional` 21. `pre-commit`: `lint-staged && npm run typecheck && npm test`. `commit-msg`: `commitlint --edit`. Hooks installed by the `prepare` script.

## R13. CI and repository automation

- **Decision**: GitHub Actions `ci.yml` on `pull_request` and `push` to `main`: job `quality` (install, lint, typecheck, format check), job `test` (unit + e2e with coverage, Testcontainers on the runner's Docker, upload coverage summary), job `docker` (build the production image). `codeql.yml` (javascript-typescript). `dependabot.yml` weekly for npm, GitHub Actions and Docker.

## R14. Containers

- **Decision**: Multi-stage `Dockerfile` on `node:26-alpine`: `deps` (npm ci), `build` (prisma generate + nest build; also used as the target of the compose `migrate` service, since it has the Prisma CLI), `runtime` (`npm ci --omit=dev --ignore-scripts`, `dist`, generated client, i18n assets, runs as `node`, `HEALTHCHECK` on `/health/live`). `docker-compose.yml`: `postgres:19-alpine`, `redis:8.12-alpine`, `rabbitmq:4.4-management-alpine` with healthchecks; `migrate` (`prisma migrate deploy`); `api` depending on all of them. Compose sets the in-network URLs (`postgres:5432`, `redis:6379`, `rabbitmq:5672`) in `environment:`, overriding `.env`, whose values target the host ports for running the API outside Docker. Ports per FR-002.
- **Verification in CI**: the `docker` job builds the image, runs it, checks `whoami` is `node` and that `/health/live` answers.

## R15. Request collection

- **Decision**: Bruno (free, file-based, versionable) collection in `bruno/` with a `local` environment (`baseUrl=http://localhost:3100`) and requests for liveness, readiness, route-not-found, validation error (en and pt-BR).
