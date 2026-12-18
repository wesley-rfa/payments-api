# Research: Create Payment with Idempotency

## R1. Where idempotency records live: PostgreSQL, not Redis

- **Decision:** A table `idempotency_keys` in PostgreSQL, unique on `(scope, key)`.
- **Rationale:**
  - The unique constraint decides, atomically, which of several concurrent requests owns a key.
  - Records survive restarts and Redis eviction (Redis may evict keys under memory pressure, which would silently re-execute a payment).
  - Records can be inspected with SQL and tested on the real database.
  - The payment row carries the same key with its own unique constraint, so a duplicate payment is impossible even if the idempotency record is lost (R5).
- **Alternatives:**
  - Redis `SET NX` with a TTL: fast, expires by itself, but not durable and not in the same database as the payment; the plan input listed Redis, and this is the deliberate deviation (decision recorded).
  - `@nestjs/idempotency`: hides the mechanics the constitution wants visible (principle IV).

## R2. Claiming a key: one statement

- **Decision:** one statement:

  ```sql
  INSERT INTO idempotency_keys (id, scope, key, fingerprint, state, lock_token, locked_at, created_at, expires_at)
  VALUES ($id, $scope, $key, $fp, 'in_progress', $token, now(), now(), now() + interval '24 hours')
  ON CONFLICT (scope, key) DO UPDATE SET
    fingerprint = EXCLUDED.fingerprint, state = 'in_progress',
    lock_token = EXCLUDED.lock_token, locked_at = now(),
    response_status = NULL, response_body = NULL,
    created_at = now(), expires_at = now() + interval '24 hours'
  WHERE idempotency_keys.expires_at <= now()
     OR (idempotency_keys.state = 'in_progress' AND idempotency_keys.locked_at < now() - interval '60 seconds')
  RETURNING id, lock_token
  ```

  A takeover resets every column, including the expiry, so the taken-over record behaves like a new one.
  - New key: the row is inserted with state `in_progress`, a random `lock_token` and `locked_at = now()`. The caller owns it.
  - Expired record (older than 24 h) or stale lock (`in_progress` and `locked_at` older than 60 s): the same statement takes it over (new fingerprint, new token). The caller owns it.
  - Otherwise no row is returned; the caller reads the existing record:
    - `completed` + same fingerprint → replay.
    - different fingerprint (either state) → `422 IDEMPOTENCY_KEY_MISMATCH`.
    - `in_progress` + same fingerprint → wait (R3).
    - no record (the owner released it between the two statements) → claim again.
  - The claim → find → claim loop is bounded by the same 10 s budget as the wait.
- **Rationale:** No window between "check" and "insert"; Postgres serializes conflicting inserts on the unique index.
- **Alternatives:** `SELECT` then `INSERT` (race); advisory locks (session state, harder to test).

## R3. Concurrent duplicates wait by polling

- **Decision:** A request that finds the key `in_progress` with the same fingerprint polls the record (50 ms, doubling, at most 250 ms between reads) for up to 10 s, counted from the request's first claim.
  - `completed` → replay.
  - Row gone (the owner failed and released it) → try to claim again; this request may then execute.
  - Still `in_progress` after 10 s → `409 IDEMPOTENCY_KEY_IN_PROGRESS`, `Retry-After: 1`.
- **Rationale:** Waiting holds no database connection or lock between reads. The alternative of blocking on a row lock would hold one pooled connection per waiting request: 50 duplicates against a pool of 10 would starve the request that does the work.
- **Alternatives:** Answer `409` immediately (Stripe's behavior): simpler, but the constitution asks that concurrent identical requests get the original result.

## R4. Ownership token and completion

- **Decision:** The owner completes with `UPDATE … SET state='completed', response_status, response_body, lock_token=NULL WHERE id=? AND lock_token=?`, and releases with `DELETE … WHERE id=? AND lock_token=?`.
- **Rationale:** If a stale lock was taken over (R2), the slow original no longer matches the token and cannot overwrite the new owner's record.
- **Which errors release:** known errors (`HttpException`, including `AppException` 4xx and the 503 for a lock timeout) happen before any commit, so the owner releases at once. Unknown errors (500: a lost connection, a client-side query timeout after the server committed) may have committed, so the owner does **not** release; the lock goes stale after 60 s.
- **Consequence:** A completion that matches no row is logged as a warning; the response is still sent to the client. `complete` runs inside the response stream (`mergeMap` + `catchError`), so its failure is logged and never turns a 201 into a 500.
- **Known limit:** after a crash or an unknown error, only payments are protected against a second execution (R5). The 001 endpoints rely on the owner finishing within 60 s; onboarding is also protected by the unique email, and rotation answers `409 API_KEY_REVOKED` instead of a replay; a retried key creation may create a second key.

## R5. The payment is protected twice

- **Decision:** `payments` has `idempotency_key` (not null) and `UNIQUE (merchant_id, idempotency_key)`, which never expires. `CreatePayment` inserts; on that unique violation (detected with the existing `isUniqueViolation` helper) it loads the existing payment and returns it if its amount, currency, description and metadata match (omitted description = `null`, omitted metadata = `{}`), else `422 IDEMPOTENCY_KEY_MISMATCH`.
- **Consequence:** a payment key is bound to its payment forever; after the 24 h replay record expires, the same request still returns the same payment (a fresh `201` without `Idempotent-Replayed`), and a different one gets `422`.
- **Rationale:** The idempotency record and the payment are written in different transactions (the record wraps the whole request). If the process stops after the payment commit but before the record completes, the stale lock is taken over after 60 s and the request runs again; the constraint turns the re-run into "return the existing payment". At most one payment per key, always (FR-010).
- **Alternatives:** One transaction for both (record + payment): needs the transaction to be passed through the interceptor into the use case (AsyncLocalStorage), a lot of machinery for the same guarantee.

## R6. Request fingerprint

- **Decision:** SHA-256 hex of `METHOD␠path␊canonical-json(body)`.
  - `path` is the URL path without the query string, lower-cased and without trailing slashes (Express routing is case-insensitive and non-strict), so `/v1/payments/` equals `/v1/payments`, and the same key on another resource (`/v1/api-keys/<id>/rotate`) is a mismatch.
  - Canonical JSON: written directly as a string from sorted object entries (never by building a new object, so a `__proto__` key cannot be dropped), no whitespace; arrays keep their order; no body → empty string.
  - Headers (including `Accept-Language`) are not part of it.
- **Rationale:** Field order and spacing do not change meaning; anything else does.

## R7. What is stored, and secrets

- **Decision:** Only 2xx results are stored: status code and the JSON body as text (`TEXT`, not `JSONB`, which would reorder keys and make replays differ from the original byte order; `NULL` for 204). The `@Idempotent()` decorator takes a `stored` function that maps the body before it is stored; the API key endpoints use it to set `key: null`. Replays return the stored body, so they never contain a secret.
- **Rationale:** Constitution VI: only hashes of API keys are stored.
- **Status code:** Nest sets `res.statusCode` from `@HttpCode` before interceptors run, so the interceptor reads it after the handler.
- **Replay headers:** `Idempotent-Replayed: true`. Route headers (`Cache-Control: no-store`) are applied by Nest on every call, including replays.

## R8. Where it runs in the pipeline

- **Decision:** A NestJS interceptor (`IdempotencyInterceptor`), opted into with `@Idempotent({ required?, stored? })` on write handlers, in `src/shared/idempotency/`.
- **Order:** guards (auth, rate limit) → interceptor (claim) → pipes (validation) → handler. A request rejected by validation has claimed the key; the error releases it (FR-009).
- **Scope:** the authenticated principal, `merchant:<id>` or `operator`.
- **Header:** `Idempotency-Key`, validated with Zod: 1–255 characters, printable ASCII (`0x20–0x7E`). Errors use `VALIDATION_FAILED` with path `headers.idempotency-key`.
- **Handler access:** the use case needs the key (R5); an `@IdempotencyKeyHeader()` parameter decorator reads the validated value the interceptor stored on the request.

## R9. Expiry and purge

- **Decision:** `expires_at = created_at + 24 h`. Expired records are taken over by the claim (R2) and deleted by a purge every 10 minutes (`@nestjs/schedule` `@Interval`), in batches of 1000 rows, repeated until a batch is short:

  ```sql
  DELETE FROM idempotency_keys WHERE expires_at <= now() AND id IN (
    SELECT id FROM idempotency_keys WHERE expires_at <= now() LIMIT 1000 FOR UPDATE SKIP LOCKED)
  ```

  The outer condition is re-checked after a row lock wait, so a record taken over meanwhile (new expiry) is not deleted; `SKIP LOCKED` skips rows a claim is changing.
- **Rationale:** Bounded table size; several instances purging at once is harmless (deletes of the same rows).
- **Alternatives:** Postgres partitioning by day (overkill), `pg_cron` (extension, not in the image).

## R10. Payment amounts in the database

- **Decision:** `amount BIGINT` with `CHECK (amount BETWEEN 1 AND 999999999999)`; Prisma maps it to `bigint`, converted to `number` in the mapper (always below `Number.MAX_SAFE_INTEGER`). Currency `CHAR(3)` with `CHECK (currency IN ('BRL','USD','EUR'))`. Status as a Postgres enum `payment_status` with the single value `pending` (feature 003 adds values with a migration).
- **Rationale:** Integers only (constitution III); the database refuses impossible values even if a bug passes them.
- **Alternatives:** `INTEGER` (max ~21 million in 2-decimal currencies, too low); `NUMERIC` (decimal semantics invite floating point in JS).

## R11. Payment ids and listing

- **Decision:** UUID v7 ids and keyset pagination by `id DESC`, reusing `src/shared/pagination/cursor.ts` (decision 025). `GET /v1/payments/:id` validates the id as a UUID (`400` otherwise) and scopes by merchant (`404` for foreign ids, decision 026).

## R12. Metadata

- **Decision:** `metadata` is a JSON object of string values: at most 20 keys, keys 1–40 characters, values at most 500 characters; stored as `JSONB`, default `{}`. Validated by Zod (`z.record` + refinement on the key count). Description, metadata keys and values reject control characters (U+0000–U+001F, U+007F): PostgreSQL text and JSONB cannot store U+0000, which would otherwise end in a 500.
