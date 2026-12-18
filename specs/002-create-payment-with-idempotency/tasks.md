# Tasks: Create Payment with Idempotency

**Input**: Design documents from `specs/002-create-payment-with-idempotency/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/openapi.yaml, quickstart.md

**Tests**: Required by the constitution (VIII): unit tests beside the code, e2e tests on real PostgreSQL.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [X] T001 Install `@nestjs/schedule` (package.json, package-lock.json)
- [X] T002 Add to prisma/schema.prisma the `Payment` model per data-model.md `Payment.id`, `Payment.merchantId`, `Payment.amount` (BigInt), `Payment.currency` (Char(3)), `Payment.status` (enum `PaymentStatus` mapped to `payment_status`, value `pending`), `Payment.description` (VarChar(255), nullable), `Payment.metadata` (Json, default `{}`), `Payment.idempotencyKey` (VarChar(255)), `Payment.createdAt`/`updatedAt`, unique `(merchantId, idempotencyKey)`, index `(merchantId, id)`, `onDelete: Restrict`; and the `IdempotencyRecord` model (`@@map("idempotency_keys")`) per data-model.md `IdempotencyRecord.scope`, `.key`, `.fingerprint` (Char(64)), `.state` (enum `IdempotencyState` → `idempotency_state`: `in_progress`, `completed`), `.lockToken`, `.lockedAt`, `.responseStatus`, `.responseBody` (Text), `.createdAt`, `.expiresAt` (index), unique `(scope, key)`; create the migration with `prisma migrate dev --create-only` and add by hand `CHECK (amount BETWEEN 1 AND 999999999999)` and `CHECK (currency IN ('BRL','USD','EUR'))` (research R10); extend test/migrations.e2e-spec.ts to prove both CHECKs reject bad rows

## Phase 2: Foundational (blocking): the idempotency layer

- [X] T003 [P] Add error codes `IDEMPOTENCY_KEY_REQUIRED` (400), `IDEMPOTENCY_KEY_MISMATCH` (422) and `IDEMPOTENCY_KEY_IN_PROGRESS` (409) to src/shared/errors/error-codes.ts, src/i18n/{en,pt-BR}/errors.json and docs/error-codes.md (catalog completeness test already covers both languages)
- [X] T004 [P] Implement src/shared/idempotency/fingerprint.ts (research R6: `canonicalJson(value)` written directly as a string from recursively sorted entries, `normalizePath(path)` lower case without trailing slashes, `fingerprint(method, path, body)` → SHA-256 hex of `METHOD path\n canonical`) and src/shared/idempotency/idempotency-key.schema.ts (1–255 printable ASCII, research R8) with unit tests (key order and whitespace ignored, arrays ordered, no body, different path/method/body differ, `__proto__` keys with different values differ, trailing slash and case ignored; header bounds and non-ASCII rejected)
- [X] T005 Implement src/shared/idempotency/idempotency.store.ts (abstract `IdempotencyStore`: `claim(scope, key, fingerprint)` → `{ owned: true, id, token } | { owned: false }`, `find(scope, key)` → record or null, `complete(id, token, status, bodyText)` → boolean, `release(id, token)`, `purgeExpired(batchSize)` → deleted count; constants `TTL_MS` 24 h, `STALE_LOCK_MS` 60 s) and src/shared/idempotency/prisma-idempotency.store.ts using the exact SQL of research R2 and R9 (token-guarded `complete`/`release`), with test/idempotency-store.e2e-spec.ts on real PostgreSQL: 20 concurrent claims → exactly one owner; completed/in-progress records are returned by `find`; an expired record and a stale lock are taken over with a new token and a new expiry, and after `complete` the next claim gets the completed record (not another takeover); `complete`/`release` with an old token change nothing; purge deletes only expired rows; a row taken over while a purge transaction holds its selection is not deleted
- [X] T006 Implement src/shared/idempotency/idempotent.decorator.ts (`@Idempotent({ required?: boolean, stored?: (body) => unknown })` metadata; `@IdempotencyKeyHeader()` param decorator reading the validated key stored on the request) and src/shared/idempotency/idempotency.interceptor.ts (research R3, R4, R7, R8 and plan "Sequence"/"Replay": no metadata → pass through; header missing → `IDEMPOTENCY_KEY_REQUIRED` when required, else pass through; invalid → `VALIDATION_FAILED` on `headers.idempotency-key`; scope from the principal; owner runs the handler, completes 2xx with `stored(body)` serialized as text inside the stream (completion failure logged, response unchanged), releases on `HttpException`, keeps the lock on unknown errors; non-owner → `find` null → claim again, mismatch `422`, replay with `Idempotent-Replayed: true` and stored status, or poll 50→250 ms, all within one 10 s budget, `409 IDEMPOTENCY_KEY_IN_PROGRESS` with `Retry-After: 1` on timeout; log key and `replayed`, never bodies) with unit tests against an in-memory store and a fake clock for every branch
- [X] T007 Implement src/shared/idempotency/idempotency-purge.job.ts (`@Interval` every 10 minutes, `purgeExpired(1000)` until a short batch, errors logged) and src/shared/idempotency/idempotency.module.ts (`ScheduleModule.forRoot()`, `IdempotencyStore` → Prisma store, interceptor as `APP_INTERCEPTOR`, purge job); import it in src/app.module.ts; unit test for the purge loop

## Phase 3: User Story 1 - Merchant creates a payment (P1) 🎯 MVP

**Goal**: `POST /v1/payments` creates a `pending` payment, idempotency key required.
**Independent Test**: create `1050 BRL` with a key → 201 `pending`; read it back.

- [X] T008 [P] [US1] Implement src/modules/payments/domain/money.ts (`CURRENCIES` = `BRL`, `USD`, `EUR` with 2 decimals; `MIN_AMOUNT` 1, `MAX_AMOUNT` 999 999 999 999 per data-model.md `Payment.amount`/`Payment.currency`), payment.ts (`Payment`, `PaymentStatus` = `pending`, `NewPayment`, `samePaymentRequest(existing, input)` for research R5) and ports.ts (abstract `PaymentRepository`: `create(merchantId, idempotencyKey, input)` → `{ payment, created }`, `findById(merchantId, id)`, `list(merchantId, beforeId, limit)`) with unit tests
- [X] T009 [US1] Implement src/modules/payments/infrastructure/prisma-payment.repository.ts (insert with `status: pending`; on `P2002` for `payments_merchant_id_idempotency_key_key` return the existing row with `created: false`; `bigint` → `number`; merchant-scoped `findById`/keyset `list`) with test/payments-repository.e2e-spec.ts (create, duplicate key returns the existing row, same key for two merchants, list order and cursor, foreign id → null)
- [X] T010 [US1] Implement src/modules/payments/application/create-payment.ts (repository `create`; when `created` is false and `samePaymentRequest` fails → `IDEMPOTENCY_KEY_MISMATCH`), get-payment.ts (`RESOURCE_NOT_FOUND`) and list-payments.ts (limit + 1, `toPage`) with unit tests against an in-memory repository
- [X] T011 [US1] Implement src/modules/payments/http/schemas.ts (`createPaymentSchema` strict object per data-model.md `Payment.amount`, `Payment.currency`, `Payment.description`, `Payment.metadata`, rejecting control characters (FR-018); `paymentIdSchema` UUID), views.ts (`PaymentView`), payments.controller.ts (`POST /v1/payments` `@Idempotent({ required: true })` 201 using `@IdempotencyKeyHeader()`; `GET /v1/payments` with `pageQuerySchema`; `GET /v1/payments/:id`) and src/modules/payments/payments.module.ts; import it in src/app.module.ts; unit tests for the schemas
- [X] T012 [US1] Add test/payments.e2e-spec.ts: create `1050 BRL` with description and metadata → 201 body per contract; each invalid input (0, -1, 10.5, "1050", above max, `brl`, `JPY`, description 256 chars, 21 metadata keys, key of 41 chars, value of 501 chars, non-string value, `\u0000` in description, metadata key or value, unknown field) → 400 `VALIDATION_FAILED` with the field path; no header → 400 `IDEMPOTENCY_KEY_REQUIRED`; empty, 256-char and non-ASCII header → 400 on `headers.idempotency-key`; none of these created a payment; no key → 401

## Phase 4: User Story 2 - A retried or duplicated request never creates a second payment (P1)

**Goal**: same key → executed once, same answer, even concurrently or after a crash.
**Independent Test**: 50 concurrent identical requests → one payment, fifty identical 201 bodies.

- [X] T013 [US2] Add test/payments-idempotency.e2e-spec.ts: replay returns the same status and byte-identical body text with `Idempotent-Replayed: true` (first answer has no such header); same body with reordered fields and spaces replays; trailing slash on the path replays; different body → 422 and the payment unchanged; a failed request (400) releases the key and a corrected retry → 201; two merchants with the same key → two payments; a record with `expires_at` moved into the past → same body returns the same payment (201, no duplicate) and a different body → 422 (US2-6); a stale `in_progress` record (`locked_at` moved back 61 s) for an existing payment → retry returns that payment (crash simulation, FR-010); a fresh `in_progress` record inserted with the real fingerprint → `409 IDEMPOTENCY_KEY_IN_PROGRESS` with `Retry-After: 1` after the wait; 50 concurrent identical requests → 1 payment, 50 × 201, identical body text (SC-001); 10 concurrent requests with one key and different bodies → exactly one 201, the rest 422; replay p95 over 200 sequential replays < 50 ms (SC-005, logged)

## Phase 5: User Story 3 - Merchant reads and lists its payments (P2)

**Goal**: read by id and list with keyset pagination, merchant-scoped.
**Independent Test**: 3 payments, page size 2 → 2 + cursor, then 1 + no cursor.

- [X] T014 [US3] Extend test/payments.e2e-spec.ts with read (200; random UUID → 404; malformed → 400 on `params.id`) and list (newest first, limit 2 + cursor, last page `nextCursor: null`, invalid limit/cursor → 400), and test/isolation.e2e-spec.ts: merchant A reading B's payment id → 404 identical (apart from `requestId`/`instance`) to a random UUID; A's list never contains B's payments; the same idempotency key used by A and B creates two payments (SC-004)

## Phase 6: User Story 4 - Existing write endpoints accept idempotency keys (P2)

**Goal**: optional `Idempotency-Key` on onboarding, create, rotate and revoke key.
**Independent Test**: rotate twice with the same key → one replacement, second answer a replay with `key: null`.

- [X] T015 [US4] Add `@Idempotent({ stored: withoutSecret })` to `POST /v1/admin/merchants`, `POST /v1/api-keys`, `POST /v1/api-keys/:id/rotate` and `@Idempotent()` to `DELETE /v1/api-keys/:id` (src/modules/merchants/http/*.controller.ts); `withoutSecret` in src/modules/merchants/http/views.ts sets the API key `key` to `null` in both response shapes; unit tests for `withoutSecret`
- [X] T016 [US4] Add test/merchants-idempotency.e2e-spec.ts: rotate twice with one key → second answer `Idempotent-Replayed: true`, same `id`/`hint`, `key: null`, exactly one replacement key in the list; create key twice → one new key; revoke twice → 204 both, second replayed; onboard twice as operator → one merchant, replay `apiKey.key: null`; the operator's key `K` and a merchant's key `K` do not collide; an invalid header (empty, 256 chars) on these endpoints → 400 on `headers.idempotency-key`; without the header everything behaves as in 001 (create twice → two keys)

## Phase 7: Polish & Cross-Cutting

- [X] T017 Extend test/secrets.e2e-spec.ts: after idempotent key creation, rotation and onboarding, no row of `idempotency_keys` contains the key value, its secret part or its hash; trace logs contain no stored response body (FR-016, FR-017)
- [X] T018 [P] Add Bruno requests in bruno/payments/ (create with `{{$guid}}`-style idempotency key saved to a variable, replay with the same key asserting `Idempotent-Replayed`, list, read) 
- [X] T019 [P] Record decisions in docs/decisions.md (PostgreSQL instead of Redis for idempotency, single-statement claim, polling wait, lock token and which errors release, payment key bound forever as second protection, fingerprint, only 2xx stored as text and secrets withheld as a IV deviation, purge job, BIGINT amounts with CHECK, technical bounds, known limit for 001 endpoints after a crash) and mark decision 027 resolved; update README (roadmap, payments quickstart, idempotency in the architecture) and specs/README.md
- [X] T020 Run quickstart.md against the compose stack (at most 90 requests per key per minute, the default rate limit) and the full gate; record SC-001 and SC-005 results in quickstart.md (SC-005 measured on the compose stack)

## Dependencies & Execution Order

- Setup (T001–T002) → Foundational (T003–T007) → user stories.
- T003 ‖ T004; T005 needs T002; T006 needs T003–T005; T007 needs T005–T006.
- US1 (T008–T012) before US2 (T013) and US3 (T014). US4 (T015–T016) needs only Foundational. T017 needs T015.
- T018 ‖ T019.

## Implementation Strategy

MVP = Setup + Foundational + US1 + US2: payments can be created safely. Then US3, US4, polish. One commit per task; gate (lint, typecheck, unit, e2e) before each commit.
