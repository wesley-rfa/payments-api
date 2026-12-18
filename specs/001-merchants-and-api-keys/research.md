# Research: Merchants and API Keys

## R1. API key format and storage

- **Decision**: A key is `sk_test_<prefix>_<secret>`. The prefix is 12 lowercase hex characters (6 random bytes). The secret is 43 base64url characters (32 random bytes, 256 bits) from `crypto.randomBytes`. Format check: `^sk_test_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$`.
  - The database stores the prefix (unique index, used for lookup), the SHA-256 of the whole key, and a hint `sk_test_<prefix>…<last 4>`.
  - Verification: hash the presented key first, find the key by prefix, then compare with the stored hash using `crypto.timingSafeEqual`; when the prefix is unknown, compare against a fixed dummy hash so both paths do the same work. The prefix is not secret (it appears in the hint), so one indexed lookup by prefix leaks nothing useful.
  - A malformed value is rejected before any database access.
- **Rationale**:
  - The secret already has 256 bits of entropy. A fast hash (SHA-256) is enough: brute force is impossible, and a slow password hash (bcrypt, argon2) would add ~50–100 ms to every request for no gain.
  - Looking up by prefix and then comparing hashes in constant time satisfies constitution VI and keeps lookup indexed.
  - The `sk_test_` marker makes leaked keys easy to recognize by secret scanners.
- **Alternatives considered**:
  - bcrypt/argon2 (meant for low-entropy passwords; too slow per request).
  - Looking up by hash directly (also safe, but the constitution asks for an explicit constant-time compare, and the prefix gives a readable hint).
  - Encrypting keys so they can be shown again (an extra secret to manage, and it breaks "shown once").

## R2. Authentication: protected by default

- **Decision**: A global guard `AuthGuard` (`APP_GUARD`) reads `Authorization: Bearer <value>`.
  - Routes marked `@Public()` (health, diagnostics) skip it.
  - Routes marked `@OperatorOnly()` (admin) accept only the operator key, compared in constant time (SHA-256 of both values, then `timingSafeEqual`, so lengths always match).
  - Every other route needs a valid, active merchant key. The guard puts a `Principal` (`{ kind: 'merchant', merchantId, apiKeyId }` or `{ kind: 'operator' }`) on the request; `@CurrentMerchant()` reads it.
  - All failures throw `AppException('UNAUTHORIZED')`; the filter adds `WWW-Authenticate: Bearer` for 401s.
- **Rationale**: Secure by default: a new controller is protected unless someone opts out on purpose (FR-004). One guard owns all credential checks.
- **Alternatives considered**:
  - `@nestjs/authentication` (first-party, but built around sessions and bearer tokens with a user model; our case is a simple API key lookup and showing it by hand is the point).
  - Passport `HeaderAPIKeyStrategy` (another dependency for ~40 lines).
  - Per-controller guards (easy to forget one).

## R3. Rate limiting per API key, shared across instances

- **Decision**: `@nestjs/throttler` 6.8 with one throttler (`default`, `ttl` 60 000 ms, `limit` = `RATE_LIMIT_PER_MINUTE`, default 100).
  - `getTracker` returns `key:<apiKeyId>` (or `operator`). Requests without a principal (public routes) are skipped.
  - `generateKey` is overridden to `rl:<throttlerName>:<tracker>`. The default key includes the controller and handler names, which would make the limit per key **per endpoint**.
  - Storage is our own `RedisThrottlerStorage` in `src/shared/rate-limit/`. One Lua script runs `INCR`, sets `PEXPIRE ttl` when the count is 1 (or when `PTTL` is -1, so a key can never live forever) and returns `{hits, pttl}`. The storage maps that to the throttler's contract:
    - `totalHits = hits`
    - `isBlocked = hits > limit`
    - `timeToExpire = timeToBlockExpire = max(1, ceil(pttl / 1000))`, in seconds
    - The guard only throws when `isBlocked` is true, so this mapping is what enforces the limit.
  - **Fail open, fast**: if the Redis client is not `ready`, the storage answers "allowed" at once. Otherwise the script call is raced against a 200 ms timeout. On error or timeout it logs a warning (at most once per 10 s) and answers "allowed" (FR-013).
  - Throttler sets the `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` headers, plus `Retry-After` on 429. Its `ThrottlerException` maps to `TOO_MANY_REQUESTS`.
- **Failed authentication** (FR-018): `AuthGuard` uses the same storage with tracker `authfail:<ip>` and limit `AUTH_FAILURE_LIMIT_PER_MINUTE` (default 20).
  - It reads the counter **before** any lookup and answers 429 if over the limit.
  - It increments the counter only when authentication fails.
  - The client IP comes from `req.ip`. Behind a proxy, `trust proxy` must be configured; this is noted in decisions.
- **Rationale**: A fixed window in Redis is simple, atomic and shared by all instances (FR-012). A custom storage is ~40 lines and shows the mechanics. Limiting failures by IP closes guessing of the operator key and DB load from invalid keys.
- **Alternatives considered**:
  - The in-memory default (per instance).
  - `@nest-lab/throttler-storage-redis` (hides the mechanics).
  - Sliding window or token bucket (out of scope).
  - Limiting all unauthenticated traffic by IP (would also throttle health probes).

## R4. Persistence model

- **Decision**: Prisma models `Merchant` and `ApiKey`, mapped to `merchants` and `api_keys`.
  - Ids are UUID v7 (`@default(uuid(7)) @db.Uuid`): random, but sortable by creation time.
  - `email` is stored lower-cased and trimmed, with a unique index.
  - `api_keys.prefix` is unique; there is an index on `(merchant_id, id)`.
  - Times are `timestamptz(3)`.
  - The first migration is created with `prisma migrate dev --create-only` and committed.
- **Rationale**: UUID v7 gives time order without a separate sort column, which makes cursor pagination trivial (R6). Lower-casing at write time keeps the unique index simple (no `citext` extension).
- **Alternatives considered**: UUID v4 (no order); `citext` email (an extension for one column); serial ids (enumerable).

## R5. Concurrency of key changes

- **Decision**: Create, rotate and revoke run in one interactive Prisma transaction with explicit `{ maxWait: 5_000, timeout: 10_000 }`. The transaction first locks the merchant row with `SELECT id FROM merchants WHERE id = $1 FOR UPDATE` (`$queryRaw`), which serializes key changes per merchant. It then reads the key scoped by `(id, merchant_id)` and applies the rule:
  - **Revoke**: if this is the only active key, fail with `LAST_ACTIVE_KEY`.
  - **Rotate**: if the key is revoked, fail with `API_KEY_REVOKED`; otherwise revoke it and insert the replacement.
- **Rationale**: The "at least one active key" rule reads several rows. A row lock on the parent merchant is the simplest correct way to make that check and the update atomic (FR-010, SC-005). Contention is per merchant only, which is negligible.
- **Alternatives considered**:
  - `SERIALIZABLE` isolation with retries (correct, but needs a retry loop).
  - Optimistic version column (same retry problem).
  - A partial unique index (cannot express "at least one").

## R6. Cursor pagination

- **Decision**:
  - **Query:** `GET /v1/api-keys?limit=20&cursor=<opaque>`, ordered by `id DESC` (UUID v7, so newest first).
  - **Cursor:** the base64url encoding of the last id of the page.
  - **Response:** `{ data: [...], nextCursor: string | null }`. The query fetches `limit + 1` rows to know whether there is a next page.
  - **Bad cursor:** a cursor that does not decode to a UUID answers `400 VALIDATION_FAILED` on `query.cursor`.
- **Rationale**: Keyset pagination is stable under inserts and costs O(limit) at any depth (constitution V). The opaque encoding lets the format change later. Feature 002 reuses the same helper for payments.
- **Alternatives considered**: offset pagination (slow on deep pages, skips or repeats rows under inserts).

## R7. Last-use tracking

- **Decision**: The auth lookup already reads `last_used_at`. If it is null or older than 60 s, the guard issues a fire-and-forget `UPDATE api_keys SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '60 seconds')`. A failure is logged and ignored.
- **Rationale**: At most one write per key per minute (FR-014). The `WHERE` clause keeps concurrent instances from writing twice.

## R8. Module layout and boundaries

- **Decision**: `src/modules/merchants/` with four layers:
  - `domain/`: `ApiKeySecret` (generate, parse, hash, hint), the `Merchant` and `ApiKey` types, and repository ports as abstract classes. It imports only `node:crypto`.
  - `application/`: `OnboardMerchant`, `ManageApiKeys`, `AuthenticateApiKey`.
  - `infrastructure/`: Prisma repositories.
  - `http/`: controllers, Zod schemas, views.
- **Cross-cutting code** lives in `src/shared/` and never imports a business module:
  - `src/shared/auth/`:
    - the decorators `@Public()`, `@OperatorOnly()` and `@CurrentMerchant()`, and the `Principal` type;
    - an abstract `ApiKeyAuthenticator` port, which `MerchantsModule` implements with `AuthenticateApiKey`;
    - the operator key check, `AuthGuard`, and `AuthModule`, which registers **both** global guards in one `providers` array, `AuthGuard` then `ThrottlerGuard`, so their order is explicit.
  - `src/shared/rate-limit/`: `RedisThrottlerStorage` and the throttler options.
- **Wiring**: `AppModule` imports `AuthModule` and `MerchantsModule`. `AuthModule` gets the `ApiKeyAuthenticator` from `MerchantsModule` through a global export.
- **Rationale**: Constitution II. The domain is testable without Nest. Shared code depends on ports, not on modules, and guard order is defined in one place.

## R9. Errors and logging

- **Decision**:
  - New catalog codes, all 409: `MERCHANT_EMAIL_TAKEN`, `LAST_ACTIVE_KEY`, `API_KEY_REVOKED`. Each has `en`/`pt-BR` text and a section in `docs/error-codes.md`.
  - With the pg driver adapter, Prisma 7's `P2002` error has no `meta.target`. The repository maps it to `MERCHANT_EMAIL_TAKEN` only when `meta.table` is `merchants` or the constraint named in `meta.driverAdapterError.cause` is the email index. Any other unique violation, such as a key prefix collision (practically impossible with 48 random bits, but possible), becomes `INTERNAL_ERROR`.
  - The filter sets `WWW-Authenticate: Bearer` on every `UNAUTHORIZED` response.
  - Logs never include the `Authorization` header (already redacted by 000) or key values.
  - The principal's `merchantId` and `apiKeyId` are added to the request log line.
- **Rationale**: FR-005, FR-015, FR-017. Logging the key id (not the key) still lets an operator trace a merchant's traffic.

## R10. Configuration

- **Decision**: New settings:
  - `OPERATOR_API_KEY`: required, secret, at least 32 characters.
  - `RATE_LIMIT_PER_MINUTE`: optional, 1–100000, default 100.
  - `AUTH_FAILURE_LIMIT_PER_MINUTE`: optional, 1–10000, default 20.
  - `.env.example` gets a clearly fake development operator key; the e2e tests generate a random one.
- **Rationale**: FR-016. Weak operator keys are refused at startup like any invalid setting.

## R11. Tests

- **Decision**:
  - **Migrations:** the e2e global setup runs `prisma migrate deploy` on the shared Postgres container before the tests.
  - **Test isolation:** each test creates its own merchants with unique emails, so tests never depend on each other or need truncation.
  - **Rate limiting:** tested in its own file, with `RATE_LIMIT_PER_MINUTE=5`, plus a test with Redis paused that checks the fail-open behavior.
  - **Concurrency:** 20 parallel rotations of one key, authenticated with a second key of the same merchant: exactly one 201, nineteen 409 `API_KEY_REVOKED`, one replacement (SC-005).
  - **Secret leaks:** a test spawns the real process with `LOG_LEVEL=trace` and scans its stdout and stderr, plus every stored column and response, for the full key, its secret part and the hash in hex and base64 (SC-003).
  - **Unit tests:** key generation, parsing, hashing, hint and constant-time compare; guard decisions; pagination cursor encoding; the throttler storage script with a Redis test double replaced by a real container in e2e.
- **Rationale**: Constitution VIII. Real Postgres is needed for row locks, and real Redis for the Lua script.
