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

## 020 — API key format and storage

- **Context:** Merchants authenticate with a secret API key. If the database leaks, the keys must not leak with it.
- **Decision:** A key looks like `sk_test_<prefix>_<secret>`:
  - the prefix is 12 random hex characters, not secret, used to find the key;
  - the secret is 32 random bytes (256 bits);
  - the database stores only the SHA-256 of the whole key and a hint (`sk_test_<prefix>…<last 4>`).

  The key is shown once, in the response that creates it. To check a key, the API hashes it, finds the row by prefix and compares the hashes with `crypto.timingSafeEqual`. When no row matches the prefix, it still compares against a fixed dummy hash, so "unknown key" and "wrong secret" take the same time.

- **Alternatives:**
  - bcrypt or argon2. They are slow on purpose, to protect weak passwords. A random 256-bit secret cannot be guessed, so the slowness would only add ~50–100 ms to every request.
  - Encrypting keys so they can be shown again. That adds another secret to protect and breaks "shown once".
  - Looking the key up by its hash. That is also safe, but the prefix gives a readable hint and an explicit constant-time comparison.
- **Consequence:** A leaked database does not reveal usable keys. A lost key cannot be recovered, only replaced. The `sk_test_` marker lets secret scanners recognize leaked keys. CodeQL's "insufficient password hash" rule flags the SHA-256 calls, because it treats anything named like a key or password as a human password. That rule is right for passwords people choose (low entropy, guessable), not for 256 random bits, so those alerts are false positives for this design.

## 021 — Protected by default: one global auth guard

- **Context:** Forgetting to protect one new endpoint would expose merchant data.
- **Decision:** `AuthGuard` is a global guard, so every route needs a credential.
  - Routes opt out with `@Public()`: health checks and diagnostics.
  - `@OperatorOnly()` routes (admin) accept only the operator key from `OPERATOR_API_KEY`, compared in constant time (both sides hashed first, so lengths match).
  - Every other route needs an active merchant key.
  - Every failure is the same `401` with `WWW-Authenticate: Bearer`, whether the key is missing, malformed, unknown or revoked.
- **Alternatives:**
  - A guard on each controller, which is easy to forget.
  - `@nestjs/authentication` or Passport. Both are built around users, sessions and tokens. Here an API key lookup is ~40 lines, and showing it by hand is the point of the project.
- **Consequence:** A new controller is protected unless someone writes `@Public()` on purpose. The guard depends on an `ApiKeyAuthenticator` port, so `src/shared/` never imports the merchants module.

## 022 — Rate limiting per API key in Redis, failing open

- **Context:** One misbehaving integration must not overload the API. With several API instances, the count must be shared.
- **Decision:** `@nestjs/throttler`, with our own Redis storage:
  - One counter per key (`rl:default:key:<apiKeyId>`) for all endpoints. The package's default key includes the controller and method names, which would make the limit per endpoint, so we override it.
  - One Lua script does `INCR` and sets the expiry on the first hit, atomically, in one round trip. The window is fixed at one minute, and the limit is `RATE_LIMIT_PER_MINUTE` (100 by default).
  - Above the limit the answer is `429 TOO_MANY_REQUESTS` with `Retry-After`. Allowed responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`.
  - **Fail open.** If Redis is down, the request is allowed and a warning is logged (at most once per 10 s). If Redis does not answer within 200 ms, the same happens, and Redis is then skipped for 5 s, so a hanging Redis slows one request, not all of them.
- **Alternatives:**
  - The in-memory default, which counts per instance.
  - The community Redis storage, which hides the mechanics.
  - Sliding window or token bucket, which are more precise but need more code.
  - Fail closed (reject when Redis is down), which would turn a cache outage into a full outage.
- **Consequence:**
  - While Redis is down, requests are not limited at all. We accept that for availability, and the warning in the logs shows it is happening.
  - A fixed window allows up to twice the limit around a window boundary.
  - The limit is per key, and a merchant may create keys freely, so a merchant with many keys gets many quotas (open question 5).
  - Authentication runs before the rate limit, so a key that is already over its limit still costs one indexed database lookup per request. A short in-process cache of valid keys would avoid it, but would also delay revocation by the cache time.

## 023 — Limit on failed authentications per client address

- **Context:** The operator key could be guessed by brute force, and every well-formed but invalid key costs a database lookup.
- **Decision:** `AuthGuard` counts failed authentications per client IP in the same Redis storage (`authfail:<ip>`, one-minute window, `AUTH_FAILURE_LIMIT_PER_MINUTE`, 20 by default). The counter is read before any lookup. Once it reaches the limit, every further attempt from that address gets `429` with `Retry-After`, even with a valid key, until the window ends.
  - `TRUST_PROXY` (number of proxies in front, 0 by default) tells Express to take the client address from `X-Forwarded-For`. With 0 the header is ignored, so a client cannot forge its address to get a fresh counter.
- **Alternatives:**
  - No limit. Merchant keys cannot be guessed anyway, but the operator key and the database load stay exposed.
  - Rate limiting all unauthenticated traffic, which would also throttle health checks.
- **Consequence:**
  - Behind a load balancer, `TRUST_PROXY` must be set. Otherwise every client shares the proxy's address, and 20 bad requests from anyone would block everyone for a minute.
  - **Known limit: bursts.** Reading the counter and counting the failure are two separate Redis calls. Requests sent all at once all read the old count before any failure is counted, so one burst can do more lookups than the limit; the limit stops sustained guessing, minute after minute. The atomic version would reserve an attempt before the lookup, but then 20 legitimate requests in flight at the same moment from one address would also be blocked. We prefer not blocking real traffic. A strong operator key (at least 32 random characters) makes guessing it hopeless anyway.
  - IPv6 addresses are counted one by one, not grouped by network. The API listens on IPv4 only today.

## 024 — Merchant row lock for key changes

- **Context:** A merchant must always keep at least one active key, and a key must be rotated only once. Two concurrent requests could both see "two active keys" and both revoke one.
- **Decision:** Creating, rotating and revoking a key run in one transaction that first locks the merchant's row (`SELECT … FOR UPDATE`). Changes to the keys of one merchant therefore run one at a time. Three limits apply:
  - `lock_timeout` (5 s): how long to wait for the lock. When it runs out, the answer is `503 SERVICE_UNAVAILABLE`, not a 500.
  - Prisma's `maxWait` (5 s): how long to wait for a free database connection to start the transaction.
  - Prisma's `timeout` (10 s): how long the whole transaction may run.
- **Alternatives:**
  - `SERIALIZABLE` isolation with retries, which is correct but needs a retry loop.
  - An optimistic version column, which has the same retry problem.
  - A database constraint, which cannot express "at least one active key".
- **Consequence:** Twenty parallel rotations of one key give exactly one success and nineteen `409 API_KEY_REVOKED` (tested). Only requests of the same merchant wait for each other's lock. While they wait, though, each one holds a database connection (the pool has 10), so a merchant sending many key changes at once could briefly slow other requests. Key changes are rare and take milliseconds, so this is acceptable.

## 025 — UUID v7 ids and keyset pagination

- **Context:** Lists must stay fast and stable on deep pages and while rows are being added.
- **Decision:**
  - Ids are UUID v7: random, but sortable by creation time.
  - Lists are ordered by `id DESC`, and the next page is `WHERE id < last id` (keyset pagination).
  - The cursor sent to the client is the last id in base64url. It is opaque, so its format can change later.
  - The query fetches `limit + 1` rows to know whether a next page exists.
- **Alternatives:**
  - Offset pagination, which gets slower on deep pages and repeats or skips rows when new ones arrive.
  - UUID v4 plus a `created_at` sort, which needs a second column in every cursor.
- **Consequence:** Every page costs the same, whatever its depth. Feature 002 reuses the helper for payments.

## 026 — Another merchant's resource is "not found"

- **Context:** Answering `403 Forbidden` for another merchant's key would confirm that the id exists.
- **Decision:** Every query includes the merchant id, so another merchant's key is simply not found: `404 RESOURCE_NOT_FOUND`, the same answer as for an id that never existed. No separate permission check exists that someone could forget.
- **Consequence:** Merchants cannot probe which ids exist. The isolation e2e tests compare both answers byte for byte, apart from the request id.

## 027 — Constitution deviation in feature 001

- **Context:** Principle IV asks every write endpoint to accept an `Idempotency-Key`.
- **Decision:** The 001 write endpoints (create merchant, create, rotate and revoke key) do not have it yet. Feature 002 builds the idempotency layer once and applies it to them too.
- **Consequence:** Until 002, retrying a create or rotate request creates another key. Revoke is already idempotent.
- **Status:** resolved by feature 002 (decision 029): all four endpoints accept an optional `Idempotency-Key`.

## 028 — Idempotency records live in PostgreSQL, not Redis

- **Context:** A merchant retries a payment request when the network fails. The API must remember which keys it has already seen. The first plan said Redis.
- **Decision:** A table `idempotency_keys`, with a unique index on `(scope, key)`. The scope is the caller (`merchant:<id>` or `operator`), so two merchants can use the same key value.
- **Alternatives:**
  - Redis `SET NX` with a TTL: fast and expires by itself. But Redis may evict keys when memory runs short, and then a retry would create a second payment without anyone noticing. It also cannot be in the same database as the payment.
  - `@nestjs/idempotency`: works, but hides exactly the mechanics this project wants to show.
- **Consequence:** One extra table and a purge job (decision 034). Records survive restarts and can be inspected with SQL.

## 029 — Claiming a key with one SQL statement

- **Context:** Fifty identical requests can arrive at the same moment. Exactly one must run.
- **Decision:** `INSERT … ON CONFLICT (scope, key) DO UPDATE … WHERE <expired or stuck> RETURNING id`.
  - New key: the row is inserted, and this request owns it.
  - Expired (older than 24 h) or stuck (in progress for more than 60 s): the same statement takes it over and resets every column.
  - Otherwise no row comes back: another request owns the key.

  Postgres decides on the unique index, so there is no gap between "check" and "insert". The four write endpoints of feature 001 use the same mechanism, with the header optional.

- **Alternatives:** `SELECT` then `INSERT` (two requests can both see "not found"); advisory locks (tied to a connection, harder to test).
- **Consequence:** Tested with 20 concurrent claims at the store level and 50 concurrent HTTP requests: one owner, one payment.

## 030 — Duplicates wait by polling, not by holding a lock

- **Context:** The constitution asks that a duplicate arriving while the first request runs gets the original result, not an error.
- **Decision:** The duplicate reads the record every 50 ms, then 100, 200, and at most 250 ms apart, for up to 10 seconds. When the first request finishes, it replays the result. If the first request failed and released the key, the duplicate runs the request itself. After 10 seconds: `409 IDEMPOTENCY_KEY_IN_PROGRESS` with `Retry-After: 1`.
- **Alternatives:**
  - Wait on a row lock (`SELECT … FOR UPDATE`). Each waiting request would hold a database connection. Fifty duplicates against a pool of 10 connections would starve the one request that does the work.
  - Answer `409` at once (Stripe does this). Simpler, but it is not the "original result".
- **Consequence:** Waiting costs a few cheap reads and no connection in between.

## 031 — A lock token, and which errors release the key

- **Context:** A slow request might finish after its key was taken over by a retry. It must not overwrite the new owner's record.
- **Decision:**
  - Each claim gets a random `lock_token`. Completing or releasing only works with the current token (`WHERE id = ? AND lock_token = ?`).
  - Known errors (validation, conflicts, the `503` of a lock timeout) happen before anything is saved, so the key is released at once and the client may retry.
  - Unexpected errors (a lost connection, a timeout after the database already committed) may have saved something. The key stays locked and goes stale after 60 seconds.
  - If storing the result fails, the client still gets its answer and a warning is logged.
- **Consequence:** The stored result always belongs to the request that is really running.
- **Limit:** a replay goes back through Nest, which sends it with the route's fixed `@HttpCode`. Every idempotent route has a fixed status, so the stored status always matches. A future handler that chooses its status at runtime would need another way to send replays.

## 032 — A payment's key is bound to it forever

- **Context:** The idempotency record and the payment are saved in different transactions. If the server stops between the two, a retry would run again.
- **Decision:** The `payments` table also has `UNIQUE (merchant_id, idempotency_key)`, and it never expires. When an insert hits it, the API loads the existing payment. It returns that payment if the request is the same (amount, currency, description, metadata), and `422 IDEMPOTENCY_KEY_MISMATCH` otherwise.
- **Alternatives:** One transaction for both, which means passing the transaction from the interceptor into the use case. That is a lot of machinery for the same guarantee.
- **Consequence:**
  - At most one payment per merchant and key, even after a crash. Tested by faking a crash: the record is left "in progress" with an old lock.
  - After the 24-hour record expires, the same request still returns the same payment, and a different one still gets `422`.
  - **Known limit:** the 001 endpoints have no such second constraint. A crash in the middle of creating a key, followed by a retry after 60 seconds, can create a second key. Onboarding is still protected by the unique email, and rotation answers `409 API_KEY_REVOKED`.

## 033 — What counts as "the same request", and what is stored

- **Decision:**
  - The fingerprint is the SHA-256 of the method, the path (lower case, no trailing slash) and the body as canonical JSON (keys sorted, no spaces). Headers do not count, so `Accept-Language` does not matter.
  - The canonical JSON is written straight to a string. Building a new object would silently drop a `__proto__` key and hide a difference.
  - Only 2xx results are stored, as text (`TEXT`, not `JSONB`, which reorders keys), so a replay is byte-identical to the original.
  - A response with a new API key is stored with `key: null`. A replay therefore never shows the secret again.
- **Two comparisons:** while the 24-hour record exists, "the same request" means the same body, field for field: omitting `metadata` and sending `"metadata": {}` are different requests (`422`). After the record expires, only the payment row is left, so the comparison uses its stored fields, where an omitted field and its default are equal. Either way no second payment is created; only the answer to such an edge-case retry can change from `422` to `201`.
- **Text must be valid Unicode:** strings with an unpaired UTF-16 surrogate (`"\ud800"`) are rejected with `400`. PostgreSQL refuses them in JSONB (a `500` that would keep the key locked) and replaces them in TEXT (the stored payment would no longer match the request).
- **Constitution deviation:** principle IV says retries get "the original result", and principle VI says only hashes of keys are stored. A replay of a key creation cannot satisfy both, so VI wins. Open question 10 asks whether the platform should keep the secret encrypted for a short time instead.
- **Consequence:** Replays answer in about 4 ms at p95 on the local compose stack (SC-005 target: 50 ms).

## 034 — Purging expired records

- **Decision:** Every 10 minutes (`@nestjs/schedule`), delete expired records in batches of 1000 until a batch comes back short. The `DELETE` repeats the "expired" condition and uses `FOR UPDATE SKIP LOCKED`, so a record that a request is taking over at that moment is not deleted.
- **Alternatives:** Partitioning the table by day, or `pg_cron`. Both are more than this needs.
- **Consequence:** The table stays small. Several instances purging at the same time is harmless.

## 035 — Payment amounts and technical bounds

- **Decision:**
  - `amount BIGINT` with `CHECK (amount BETWEEN 1 AND 999999999999)`, and `currency CHAR(3)` with `CHECK (currency IN ('BRL','USD','EUR'))`. The database refuses impossible values even if a bug lets them through.
  - Prisma returns `bigint`, and the mapper converts it to `number`. The `CHECK` keeps every value far below `Number.MAX_SAFE_INTEGER`, so the conversion is exact.
  - Text fields reject control characters: Postgres cannot store U+0000, which would otherwise end in a 500.
  - Technical bounds: description up to 255 characters; metadata up to 20 keys, keys of 1–40 characters, values up to 500 characters; replays kept 24 hours; waits of 10 seconds; stale locks after 60 seconds. These keep rows small and are not business rules (open questions 9 and 11).
- **Alternatives:** `INTEGER` caps out near 21 million in two-decimal currencies. `NUMERIC` invites decimal arithmetic in JavaScript.
- **Consequence:** Money is always an exact integer, from the API to the database.

## 036 — The payment state machine lives in one domain file

- **Context:** A payment moves `pending → authorized → captured`, or ends in `failed` or `canceled`. If any code could set `status`, sooner or later a bug would capture a canceled payment.
- **Decision:** `src/modules/payments/domain/payment-state-machine.ts` holds the only table of allowed changes: `confirm` from `pending`, `capture` from `authorized`, `cancel` from `pending` or `authorized`. `transition()` checks the table and returns both the new fields and the history entry. Everything else is rejected with `409 PAYMENT_INVALID_TRANSITION`, and the message names the current status and the action. The file has no NestJS or Prisma imports, so its tests run in milliseconds and cover all 5 × 3 pairs.
- **Alternatives:** A state machine library (XState) is far more than five states need. Checking the status in each use case spreads the rule over several files.
- **Consequence:** One place to read and test. CHECK constraints in the database (decision 041) back it up.

## 037 — A row lock is held while the provider is called

- **Context:** Twenty captures of the same payment can arrive at once. Only one may reach the provider.
- **Decision:** Each transition opens a transaction, takes `SELECT … FOR UPDATE` on the payment row (filtered by merchant), reads the current status, calls the provider, then updates the row and writes the history entry before committing. Concurrent requests wait for the lock and then see the new status, so they get `409`. The lock waits at most 3 seconds (`lock_timeout`), and the whole transaction at most 15 seconds.
- **Alternatives:** Optimistic locking (a `version` column) lets every request call the provider first and lose only at the update: the provider would see twenty captures. A distributed lock in Redis adds a second system that can disagree with the database.
- **Cost:** A database connection stays busy during the provider call (about 50 ms here; seconds with a slow real provider). That is why the pool size is a setting and why a full pool answers `503` (decision 039).
- **Consequence:** Tested: 20 concurrent captures give one `200` and nineteen `409` in 20 of 20 runs, with exactly one capture at the provider.

## 038 — The fake provider has its own connection pool

- **Context:** While a transition holds a connection from the payments pool, the fake provider also needs to write to the database. With one shared pool, ten transitions on a pool of ten would each wait for an eleventh connection that never frees up: a deadlock.
- **Decision:** The fake provider module creates its own Prisma client with its own small pool (5 connections). A real provider is a separate system anyway, and never shares our pool.
- **Alternatives:** Keeping the provider's memory in RAM would lose it on restart, and then a retry after a timeout could authorize twice. A pool large enough to "never" run out only moves the limit.
- **Consequence:** The payments pool can run out under load, but it can no longer deadlock.

## 039 — Waits that run out answer 503, never 500

- **Decision:** Four "the database is busy" errors become `503 SERVICE_UNAVAILABLE` with `Retry-After: 1`: Postgres `lock_timeout` (55P03) and `statement_timeout` (57014), Prisma's transaction timeouts (P2024, P2028), and node-postgres' "timeout exceeded when trying to connect" when no pooled connection frees up within 2 seconds. The check lives in `isBusyError`. The error filter applies it to every request, so the same `503` comes from authentication, the idempotency layer and plain reads, not only from transitions; the idempotency layer also releases the key, because a busy database rolled the work back.
- **Why:** A `500` says "our bug"; this is load, and the client should simply try again a moment later.
- **Consequence:** Tested with a pool of 4 and 16 simultaneous transitions (every answer is `200`, `409` or `503`), and with a pool of 2 held by transitions (an authenticated read and a keyed confirm both get `503`, and the same key works once the pool frees up).

## 040 — History is written in the same transaction as the change

- **Decision:** Every change of status inserts one row in `payment_events` (type, from, to, failure code, time) inside the transaction that changes the payment. Creating a payment also writes its `created` entry. Payments created before this feature got their `created` entry from the migration (backfill, using their `created_at`). `GET /v1/payments/:id/events` lists the history oldest first, with cursor pagination.
- **Alternatives:** Writing history after the commit can lose entries on a crash. Database triggers hide the rule from the code.
- **Consequence:** Replaying the history of any payment always gives its current status (tested for every payment in the history suite). This table is the base for the outbox in feature 004.

## 041 — Consistency CHECKs in a second migration

- **Decision:** The database also refuses impossible rows: a `failed` payment must have a `failure_code` and `failed_at` and other statuses must not; `authorized_at` exists exactly from `authorized` on; and so on. Failure codes and the provider's operation names are `CHECK (… IN (…))` on `VARCHAR`, not Postgres enums.
- **Why a second migration:** The first adds the columns and backfills; the CHECKs come after, so a failure points to exactly one of the two steps.
- **Why not enums:** Adding a value to a Postgres enum is awkward to roll back, and codes will grow (refunds in 006).
- **Consequence:** Even a bug that skips the state machine cannot store a contradictory payment.

## 042 — A fake provider that behaves like a real one

- **Context:** The project must never use a real payment provider, but the interesting failures (timeouts, outages, retries) come from the provider.
- **Decision:** `src/modules/fake-provider/` plays an external system:
  - Its own table, `fake_provider_operations`, remembers every operation by an idempotency key `<paymentId>:<operation>`. Asking again with a known key returns the recorded answer and changes nothing.
  - The merchant sends a test token instead of card data: `pm_test_success`, `pm_test_declined`, `pm_test_insufficient_funds`, `pm_test_provider_unavailable`, `pm_test_flaky` (fails once, then works) and `pm_test_timeout` (records the authorization at once but answers too late).
  - The payment stores the payment method the provider recorded. After a timeout, a retry with another token gets the first attempt's result, as a real provider would.
  - Cancel always calls `void`, even for a `pending` payment: an authorization whose answer timed out may exist at the provider, and the void releases it (or does nothing).
  - It refuses impossible requests (capture after void, void after capture, authorize after void). The checks and the insert run under a per-payment advisory lock in its own transaction, so even a call the client already abandoned cannot slip in between. What happens when such a refusal reaches the API is decision 045.
  - It looks operations up by payment through an index, because those lookups run while the payment row lock is held.
- **Consequence:** Every scenario of a real integration can be tested without network access or credentials. Replacing it with a real provider means writing one adapter for the `PaymentProvider` port.

## 043 — Retry only "unavailable" answers, never timeouts, inside the request

- **Decision:** The provider client gives each call `PROVIDER_TIMEOUT_MS` (2 s by default). If the provider says it is unavailable, it retries up to `PROVIDER_MAX_RETRIES` (2) times, waiting 100 ms, then 200 ms. If the call times out, it does not retry: the outcome is unknown, the payment stays as it was, and the client gets `503 PROVIDER_UNAVAILABLE` with `Retry-After: 1`. The next request (from the client) asks the provider again with the same idempotency key and learns what really happened.
- **Why not retry timeouts:** The provider may have done the work. Waiting again inside the request only makes the client wait longer, and the provider's idempotency already makes the next attempt safe.
- **Startup check:** the settings are refused if the lock wait plus every attempt and backoff could exceed the 15-second transaction limit.
- **Alternatives:** `@nestjs/resilience` (retries, timeouts, circuit breaker) is a good fit for a real provider; here the rules are small enough to read in one function, and the circuit breaker is left for later.
- **Consequence:** The client never waits more than a few seconds, and never gets two authorizations.

## 044 — Retry-After on Problem Details

- **Decision:** `AppException` takes an optional `retryAfterSeconds`, and the error filter sends it as the `Retry-After` header. Used for `PROVIDER_UNAVAILABLE` and for every busy `SERVICE_UNAVAILABLE`.
- **Consequence:** Clients and SDKs know when to try again without parsing the message.

## 045 — After a timeout, the payment follows the provider

- **Context:** A capture times out (`503`), but the provider did capture. The payment is still `authorized` here. If the merchant now cancels, the provider refuses the void ("already captured"). Without special handling that is a `500` on every try, and the payment shows the wrong status forever. The same happens the other way (a void that timed out, then a capture or a confirm).
- **Decision:** The fake provider marks these refusals with what it already did (`captured` or `voided`). When the API gets one, it moves the payment to that state in the same transaction (with a history entry, as any change) and answers `409 PAYMENT_INVALID_TRANSITION` with the new status. A refusal that the state machine cannot follow (for example "already captured" for a `pending` payment) stays a `500` with an error log: then the systems really drifted.
- **Alternatives:** Answering `409` without changing the payment leaves it wrong. Storing an "in doubt" marker and allowing only the same action until it is resolved is stricter, but needs one more table and a way out of the doubt. A background reconciliation job is what a real integration also needs; it can come later.
- **Consequence:** The merchant sees the truth on the first request after the timeout, and no request can be stuck on `500`.

## 046 — The shutdown watchdog outlasts a payment transition

- **Decision:** `SHUTDOWN_TIMEOUT_MS` now defaults to 20 s, above the 15 s transaction limit, and Docker gets `stop_grace_period: 25s`. Lower values are still accepted (the shutdown test uses 1 s), so this is a default, not a startup check.
- **Why:** Forcing exit in the middle of a transition, after the provider acted, would leave the payment behind the provider. Provider idempotency makes that recoverable, but there is no reason to cause it.
- **Consequence:** A rolling deploy can take up to 20 s per instance in the worst case.

## 047 — Events are written in the same transaction as the change (transactional outbox)

- **Context:** Other parts of the system (the summary now, webhooks in 005) must learn about every payment change. Publishing to RabbitMQ right after the database commit can lose an event: the process can die between the two, or the broker can be down. Publishing before the commit can announce a change that is then rolled back.
- **Decision:** Every payment change inserts a row into `outbox_events` in the same transaction as the change and its history entry. If the transaction rolls back, the event never existed. A separate relay sends the rows to RabbitMQ later. The table does not know about payments: it has `aggregate_type` and `aggregate_id`, so refunds and webhooks reuse it without a migration.
- **Alternatives:** Publish after commit (loses events); a distributed transaction between Postgres and RabbitMQ (not supported, slow); change data capture with Debezium (one more system to run); `@nestjs/outbox` (first-party, but here the goal is to show and explain each step).
- **Consequence:** Delivery is at least once, never "at most once". Consumers must handle duplicates (decision 052).

## 048 — Each payment's events are numbered

- **Decision:** `payment_events` gains a `sequence` (1 for `created`, then +1 per change), unique per payment. It is taken as `max + 1` while the payment row is locked, so two changes never get the same number. Existing history was numbered by a migration, `created` first.
- **Why:** RabbitMQ does not keep order across retries and redeliveries. With the number, a consumer knows that event 3 is newer than event 2 even if it arrives first.
- **Consequence:** Consumers compare numbers instead of trusting arrival order.

## 049 — A versioned envelope that carries the whole payment

- **Decision:** Every event has the same envelope: `id` (UUID v7), `type` (`payment.captured`), `version` (1), `occurredAt`, `merchantId`, `sequence`, `paymentId`, `previousStatus`, and `data.payment`, a snapshot of the payment as the API returns it after the change. The request id travels as the message's `correlationId`, so one request can be followed from the HTTP log to every consumer's log. The JSON schema is in `specs/004-outbox-and-domain-events/contracts/`.
- **Why the whole payment:** A consumer never has to call back to the API to know the current state, and the newest event alone is enough to rebuild it.
- **Versioning:** New fields can be added to version 1. Removing or changing a field means a new `version`, published next to the old one until consumers move.

## 050 — The relay: leases, `mandatory` and publisher confirms

- **Decision:** Every API instance runs the relay. Each round:
  1. claims up to 100 waiting rows with `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING`, setting a 30 s lease. Two instances never claim the same row, and no lock is held while talking to the broker;
  2. publishes them with `mandatory: true` on a confirm channel;
  3. marks the confirmed ones as published. A broker "no" (nack, or no queue for the message) counts an attempt and waits 1 s, then 2 s, 4 s… up to 60 s. An unknown result (timeout, lost connection) only releases the lease, without counting an attempt.
- **Alternatives:** Hold `FOR UPDATE` during the publish (a slow broker holds database locks); a separate relay process (one more thing to deploy; the lease already makes many relays safe); polling with `LISTEN/NOTIFY` (faster, but more code for a few hundred milliseconds).
- **When the broker does not answer:** the next round waits twice as long each time (500 ms, 1 s, 2 s… up to 60 s), so a slow or broken broker gets neither a busy loop nor a pile of copies.
- **Consequence:** If the broker is down, events wait in the table and leave when it returns. Order is not guaranteed (two relays, retries, backoff): consumers use `sequence` (decision 048). A crash between publish and "mark as published" sends the event twice, which consumers handle.

## 051 — Retry queue and dead-letter queue for each consumer

- **Decision:** Exchange `payments.events` (topic). Each consumer `C` has three queues: `C` (bound to its patterns), `C.retry` (no reader; expired messages go back to `C`) and `C.dlq`. When handling fails, the consumer republishes the message to `C.retry` with a per-message delay (1 s, 2 s, 4 s…) and `x-attempt`, waits for the broker's confirm, and only then acks the original. After 5 attempts the message goes to `C.dlq` with `x-attempt` and `x-error`. A busy or unreachable database does not count as an attempt: it is not the message's fault.
- **Alternatives:** `nack` with requeue (instant hot loop, no count); the delayed-message plugin (not in the official image); quorum queues' delivery limit (no delay between attempts).
- **Redrive:** after fixing the cause, move the messages from `C.dlq` back to `C` (management UI, "Move messages"). The inbox makes it safe.
- **Known limit:** RabbitMQ expires only the message at the head of a queue, so a short delay can wait behind a longer one in `C.retry`.
- **Consequence:** One bad message never blocks the others, and nothing is lost: if even the republish fails, the message is returned to the queue.

## 052 — Idempotent consumers with an inbox table

- **Decision:** `processed_events (consumer, event_id)` is the primary key. A consumer inserts the pair with `ON CONFLICT DO NOTHING` and applies its effect in the same transaction. If the insert did nothing, the event was already handled and is only acked. The ack happens after the commit. Two copies handled at the same moment: the second waits on the unique index and then sees the conflict.
- **Concurrency:** `prefetch` 2 per consumer and instance, so a backlog uses at most two database connections.
- **Consequence:** Duplicates (from the relay or from redrives) are counted once.

## 053 — The summary keeps each payment's latest state, not counters

- **Decision:** `payment_summary_entries` has one row per payment with its latest known status and sequence. An event updates it only if its sequence is higher. `GET /v1/payment-summary` groups the caller's rows by currency and status.
- **Why not `+1`/`-1` counters:** with events out of order or payments created before 004 (no `created` event), counters can go negative forever. With per-payment state, order does not matter and nothing is ever negative.
- **Cost:** one row per payment. Fine at this scale; millions of payments per merchant would need pre-aggregation.
- **Consequence:** The summary is eventually consistent: a few seconds behind the requests.

## 054 — Each messaging test file gets its own broker and database

- **Decision:** The relay and consumers are off in the shared test setup. Each feature-004 e2e file starts its own RabbitMQ container and its own migrated database on the shared Postgres, and turns them on.
- **Why:** With one shared broker, the relay of one file would publish another file's events, and pausing the broker for an outage test would break every other file.
- **Consequence:** These files take a few seconds more to start, and never interfere with each other.

## 055 — Retention and shutdown budget for events

- **Decision:** Every 10 minutes a job deletes, in batches of 1,000, events published more than 7 days ago and inbox records older than 7 days. Unpublished events are never deleted. On shutdown the relay and the consumers wait at most 2 s each for work in progress; anything cut short is sent again later.
- **Why 7 days:** much longer than any retry or redelivery, so a duplicate can never arrive after its inbox record is gone.
- **Consequence:** Shutdown stays under the 20 s watchdog (decision 046).

## 056 — Webhook signing secrets are encrypted, not hashed

- **Context:** API keys are stored only as hashes (decision 018): the API only has to compare them. A webhook secret is different: the API must read it to sign every request.
- **Decision:** The secret (`whsec_` + 32 random bytes) is shown once, on creation and rotation, and stored encrypted with AES-256-GCM under `WEBHOOK_SECRET_KEY` (a 32-byte key from the environment, refused if missing). The stored value is `v1.<iv>.<tag>.<ciphertext>`; the endpoint id is "additional authenticated data", so a ciphertext copied to another endpoint's row does not decrypt. Deleting an endpoint wipes its ciphertext. Idempotent replays of creation and rotation answer `secret: null`, so the stored response never holds the secret.
- **Alternatives:** Plain text in the database (a dump leaks every secret); a KMS or Vault (the right answer in production, out of scope here); hashing (impossible: we need the secret back).
- **Guards:** the IV and the 16-byte tag lengths are checked before decrypting, and the app refuses to start in production with the example key of `.env.example`.
- **Consequence:** A database dump alone cannot forge webhooks. Losing `WEBHOOK_SECRET_KEY` means every endpoint must rotate its secret. `v1.` leaves room for key rotation later.

## 057 — Webhook URLs: HTTPS, no private addresses, checked again on every attempt (SSRF)

- **Context:** A webhook makes our server call a URL that a merchant typed. Without care, a merchant could make us call `169.254.169.254` (cloud metadata), `localhost` or the internal network: Server-Side Request Forgery.
- **Decision:** On registration and update the URL must be `https:`, absolute, without user, password or fragment, at most 2,048 characters, and must not be `localhost`, `*.localhost` or an IP literal in a blocked range (loopback, private, link-local, CGNAT, multicast, reserved, and the IPv6 forms that can carry such an IPv4 address: IPv4-mapped, SIIT, NAT64 including local-use `64:ff9b:1::/48`, 6to4, Teredo; plus the documentation and discard ranges). On every attempt the sender checks the URL again and resolves the host itself: if any address is blocked the attempt fails, and the connection uses exactly the addresses it checked, so a DNS answer cannot change between check and connect (DNS rebinding). As a last guard, the address actually connected to is checked. Redirects are never followed. It uses its own HTTP agent, so a proxy from the environment cannot bypass the checks. Any port is allowed.
- **Local development:** `WEBHOOK_ALLOW_HTTP` and `WEBHOOK_ALLOWED_PRIVATE_HOSTS` (for example `host.docker.internal`) relax this for a receiver on your machine. The app refuses to start with either set in production.
- **Alternatives:** Checking only at registration (DNS can change later); a library with an SSRF plugin (a dependency for about 40 lines); an egress proxy (the best answer in real infrastructure, out of scope).
- **Consequence:** A blocked address is a failed attempt (DNS may be fixed), not an instant death. Logs show the endpoint id, never the URL, which may contain a token.

## 058 — Webhook deliveries are driven by the database, not by broker delays

- **Context:** Feature 004 retries consumers with RabbitMQ delay queues. Webhook retries wait up to hours, merchants must list their deliveries, and a resend needs the original body.
- **Decision:** RabbitMQ only brings payment events to a second consumer, `webhooks.dispatch`. In its inbox transaction it inserts one `webhook_deliveries` row per endpoint that should get the event: enabled, not deleted, created before the event, and subscribed. The row stores the exact body to send. A worker in every instance sends due rows and records each attempt on the same row.
- **Alternatives:** One RabbitMQ message per attempt with a delay (RabbitMQ only expires the head of a queue, decision 051, so a 6 h wait would block a 1 min one; and nothing to list); a job library such as BullMQ (another moving part in Redis, which may evict keys).
- **Consequence:** The table is the source of truth: list, resend and retention are plain queries. Polling every 200 ms costs a cheap indexed query.

## 059 — The delivery worker: slots, leases and a cap per endpoint

- **Decision:** Each instance has `WEBHOOK_CONCURRENCY` (10) slots and claims only as many due rows as it has free slots, so a claimed row never waits in memory. A claim sets a lease (`locked_until` = time limit + 15 s) and a random `lease_token`. The result is written only `WHERE id AND lease_token AND status = 'pending'`, so a late answer from an expired lease, a resend or a cancel always wins over it. At most `WEBHOOK_MAX_IN_FLIGHT_PER_ENDPOINT` (2) deliveries of one endpoint hold a lease at the same time, counted across all instances.
- **How the cap holds across instances:** claims take a transaction-level advisory lock (`pg_advisory_xact_lock`), so they run one at a time and each sees the leases the previous one took. The claim is one short query, so this costs little.
- **Why:** one endpoint that hangs for 5 s on every attempt can hold at most 2 slots anywhere; the other endpoints keep their speed (tested: a healthy endpoint gets 12 events in under 5 s while another hangs).
- **Re-check on the row:** the claim's `UPDATE` repeats `status = 'pending'`, the due time and the free lease on the row it updates. Under READ COMMITTED a row changed after the query started (canceled by a delete, finished by a late result) is read again there and skipped, so a deleted endpoint is never called. Retention re-checks its conditions the same way.
- **Crash or stop:** if shutdown begins while a claim runs, the claimed rows are given back at once. An attempt cut short is not recorded; its lease expires and it is sent again (at least once). On shutdown the worker waits 1 s, then aborts what is left.
- **Consequence:** A merchant may receive the same event twice and must deduplicate on the event id (the contract says so).

## 060 — Signature format `t=…,v1=…`

- **Decision:** `Payments-Signature: t=<unix seconds>,v1=<hex HMAC-SHA-256(secret, "<t>.<raw body>")>`, computed on every attempt. Other headers: `Payments-Event-Id`, `Payments-Event-Type`, `Payments-Delivery-Id`, `User-Agent: payments-api-webhooks/1`. The contract shows a Node.js `verify` with `timingSafeEqual` and a 5-minute tolerance; the e2e tests use exactly that function.
- **Why the timestamp:** a captured request is useless after 5 minutes (replay protection). The body in the HMAC detects any change. `v1` lets a new scheme be added next to the old one.
- **Alternatives:** HMAC of the body only (replayable forever); asymmetric signatures (heavier for merchants, no benefit when each merchant has its own secret).

## 061 — Retry schedule: exponential backoff with equal jitter

- **Decision:** After failed attempt `n` wait `min(base × 2^(n-1), max)`, then pick a random time between half and all of it. Defaults: base 60 s, max 6 h, 10 attempts, so the nine waits add up to about 4.3 to 8.5 hours. Success is any `2xx` within 5 s, from connection to the last byte read (at most 64 KiB of the answer is read). Anything else fails: other statuses, redirects, timeouts, connection or TLS errors.
- **Why jitter:** when a merchant's server comes back, its retries arrive spread out instead of all at the same second.
- **Consequence:** All of it is configuration, so tests and the quickstart run the schedule in seconds.

## 062 — A dead delivery is the webhook dead-letter queue

- **Decision:** After the last attempt the delivery becomes `dead`, keeps its last status code or error, and is never tried again on its own. The merchant sees it in `GET /v1/webhook-endpoints/:id/deliveries` and can send it again with `POST /v1/webhook-deliveries/:id/retry` (`202`): attempts start from zero. Only `delivered` or `dead` can be resent; `pending` answers `409 WEBHOOK_DELIVERY_NOT_RETRYABLE`. The resend is one conditional `UPDATE`, so two at once cannot both succeed.
- **Alternatives:** A separate RabbitMQ DLQ (merchants cannot see it); deleting failed deliveries (lost forever).
- **Consequence:** The merchant can fix their server and recover every missed event without help.

## 063 — Endpoints: soft delete, `*` subscriptions, a limit of 10 under a lock

- **Soft delete:** deleting an endpoint marks `deleted_at`, wipes its secret and cancels its pending deliveries in the same transaction; its history stays until retention removes it. The dispatcher reads endpoints `FOR SHARE`, so a delete waits for an insert in progress (and then cancels it) or is seen by it.
- **Subscriptions:** `["*"]` (the default) or 1 to 5 explicit types (1 to 9 since the refund types of feature 006, decision 073). `*` also receives types added later, such as refunds in feature 006.
- **Limit:** at most 10 endpoints per merchant (a technical limit; open question 19). The check runs under a per-merchant advisory lock, so two creations at the same time cannot make 11. An advisory lock keeps the webhooks module from locking the merchants table (module boundaries).
- **Rotation:** replaces the secret at once, like API keys (decision 025); a grace period is open question 18.
- **Known limit:** "created before the event" compares the endpoint's `created_at` (database clock) with the event's `occurredAt` (application clock). A few milliseconds of clock skew can decide whether an endpoint registered at the same moment as a payment change gets that event.

## 064 — Retention of webhook deliveries

- **Decision:** Every 10 minutes a job deletes, in batches of 1,000, delivered, dead and canceled deliveries last changed more than 30 days ago, and cancels any pending delivery whose endpoint is deleted (a safety net). Pending deliveries are never deleted.
- **Consequence:** The table stays small; 30 days is a technical default (open question 19).

## 065 — Tests do not read the developer's webhook settings

- **Context:** The config module reads `.env`. Turning on `WEBHOOK_ALLOW_HTTP` locally for the quickstart made a production-mode test refuse to start.
- **Decision:** The shared test environment pins `WEBHOOK_ALLOW_HTTP=false` and an empty `WEBHOOK_ALLOWED_PRIVATE_HOSTS`; files that need a local receiver turn them on. Webhook e2e files that run the worker use their own database and broker (decision 054).
- **Consequence:** The suites give the same result whatever is in a developer's `.env`.

## 066 — Refunds: reserve, call the provider, finish (no lock during the call)

- **Context:** A capture happens once per payment, so feature 003 holds the payment's row lock while it calls the provider. Refunds of one payment are many and can arrive at the same time; holding the lock for a provider round trip would queue them all and keep a database connection busy per request.
- **Decision:** Creating a refund takes three steps. (1) Reserve: with the payment locked, check it is `captured`, compute what is still refundable, insert the refund as `pending` with a lease, and write `refund.created` to the outbox. (2) Call the provider with no transaction open. (3) Finish: lock the payment again and record the answer, but only if the refund is still `pending` and still holds this request's lease.
- **Alternatives:** Hold the lock during the call (simple, but slow refunds block each other); optimistic concurrency on `refunded_amount` with a retry loop (pending amounts still need a row).
- **Consequence:** Twenty refunds of one payment at once take milliseconds each under the lock, and exactly the right number succeed (SC-001).

## 067 — A pending refund holds its amount

- **Decision:** Refundable amount = captured amount − succeeded refunds − pending refunds. It is computed under the payment lock, so a refund whose answer is still unknown keeps its money reserved until it ends. A declined or abandoned refund gives its amount back.
- **Why:** Without counting pending refunds, a refund whose provider call timed out (and may have gone through) could be refunded again by another request.
- **Second guard:** The simulated provider also refuses a refund above what it captured, as a real provider would.
- **Consequence:** The total refunded can never pass the captured amount, even with slow or lost answers. Too much answers `409 REFUND_EXCEEDS_REFUNDABLE` with `details.refundableAmount`.

## 068 — `201` when the provider answered, `202` while the answer is unknown

- **Decision:** A refund the provider approved or declined answers `201` (`succeeded` or `failed`). If the provider was unavailable or timed out, the refund stays `pending` and the answer is `202`; a background worker finishes it. The idempotency layer stores the status code, so a repeat of a `202` also answers `202`.
- **Alternatives:** Answer `503` and let the merchant retry (but the money is already reserved, and maybe already refunded); block until the provider answers (ties up the request).
- **Consequence:** The merchant always gets a refund id, and learns the end through `GET /v1/refunds/:id` or the `refund.succeeded` / `refund.failed` webhooks.

## 069 — After the reservation, nothing becomes an error

- **Decision:** Once the refund row exists, any failure in the provider call or in the finish step (busy lock, pool timeout, a bug) is logged and the request answers `202` with the pending refund. Its lease expires and the worker finishes it.
- **Why:** An error answer releases the idempotency key. The merchant would then send a new request, and a second refund would be reserved for money that is already reserved, or already refunded.
- **Consequence:** The only errors a refund request can return happen before anything is written.

## 070 — Background refund worker with leases

- **Decision:** `RefundWorker` runs in every instance (`REFUND_WORKER_ENABLED`). Every `REFUND_RETRY_POLL_MS` it claims up to `REFUND_RETRY_BATCH` due pending refunds with `FOR UPDATE SKIP LOCKED`, gives each a lease and a token, and repeats the conditions on the updated row (decision 059). Each refund is attempted once and rescheduled with backoff. On shutdown it waits 1 s; an unfinished refund keeps its lease, which expires, and is tried again.
- **Why safe:** Every attempt of one refund uses the same provider key (`<refundId>:refund`), so a repeated call returns the refund the provider already made instead of refunding twice.
- **Consequence:** A restart or a crash never loses or duplicates a refund (tested by stopping an instance with a refund pending).

## 071 — Give up only after a definite "unavailable"

- **Decision:** An unknown answer counts an attempt. After `REFUND_MAX_ATTEMPTS` (default 8, at least 2) the refund fails with `provider_unavailable` only if every unknown answer was "unavailable", which means the provider did nothing. If any attempt timed out, the provider may have refunded (an "unavailable" later does not undo that), so the refund stays `pending` at the longest wait and a warning is logged. `last_error` remembers it: once `timeout`, it never goes back to `unavailable`.
- **Alternatives:** Fail after the last attempt whatever happened (could tell the merchant "failed" for money that was actually returned); look only at the last attempt (found in the PR review: a timeout followed by outages would release the amount, and a second refund could pay the customer twice).
- **Consequence:** The API never reports a refund as failed while the money might have moved. A refund stuck in timeouts needs a person (open question 21).

## 072 — A payment stays `captured` until it is fully refunded

- **Decision:** The payment has `refundedAmount` and `refundedAt`. A partial refund keeps it `captured` and only adds to `refundedAmount`; it becomes `refunded` when nothing is left. Every refund that succeeds writes a `refunded` history entry with the refund id and amount (`captured → captured` or `captured → refunded`), so the history replays both the status and the refunded amount (SC-004).
- **Alternatives:** A `partially_refunded` status (one more state for every consumer to handle; open question 24).
- **Consequence:** Database checks keep `refunded_amount` between 0 and the amount, and `refunded` exactly when it equals the amount.

## 073 — A refund is its own resource and aggregate

- **Decision:** Refunds have their own table, id (UUID v7), endpoints (`POST/GET /v1/payments/:id/refunds`, `GET /v1/refunds/:id`) and events (`refund.created`, `refund.succeeded`, `refund.failed`, aggregate `refund`, sequence 1 and 2). The payment also emits `payment.refunded` with its new `refundedAmount`. Attempts, lease and provider reference stay internal.
- **Consequence:** A merchant can follow each refund separately, and the summary and webhooks learn about refunds through the same outbox (webhooks can subscribe to the 4 new types; the explicit list now allows 1 to 9 types).

## 074 — Refund test tokens

- **Decision:** Three new tokens authorize and capture like `pm_test_success`, and only change refunds: `pm_test_refund_declined` (declined, recorded), `pm_test_refund_unavailable` (unavailable on every call, nothing recorded) and `pm_test_refund_timeout` (recorded at once, but the first answer arrives too late).
- **Consequence:** Every refund outcome can be shown with plain requests, in tests, Bruno and the quickstart.

## 075 — One backoff function for webhooks and refunds

- **Decision:** The exponential backoff with equal jitter of decision 061 moved to `src/shared/retry/backoff.ts`. Refunds use it with their own settings (`REFUND_RETRY_BASE_MS` 60 s, `REFUND_RETRY_MAX_MS` 1 h).
- **Consequence:** One tested function; each feature keeps its own schedule.

## 076 — The refund idempotency key is also kept on the refund row

- **Decision:** Besides the shared idempotency layer, each refund stores its key (unique per merchant) with the requested amount and reason. A request whose key already made a refund gets that refund back if it asks for the same thing (same payment, amount and reason), or `422 IDEMPOTENCY_KEY_MISMATCH` otherwise.
- **Why:** Idempotency records expire; the refund row does not. Even after the record is gone, the same key never makes a second refund.
- **Consequence:** An omitted amount is stored as "no amount", so a repeat of "refund everything" matches itself and not a later explicit amount.

## 077 — Machine-readable error details

- **Decision:** Problem Details answers can carry a `details` object with values a client can act on, never translated: `refundableAmount` for `REFUND_EXCEEDS_REFUNDABLE`, `currentStatus` and `action` for `PAYMENT_INVALID_TRANSITION`.
- **Why:** The translated `detail` text is for people; a program should not parse it.
- **Consequence:** Payment event schemas stay at version 1: the refund fields are additions (new type, new status value, new fields), which consumers already ignore when unknown.
