# Tasks: Merchants and API Keys

**Input**: Design documents from `specs/001-merchants-and-api-keys/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/openapi.yaml, quickstart.md

**Tests**: Required by the constitution (VIII): unit tests beside the code, e2e tests on real Postgres and Redis.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [X] T001 Install `@nestjs/throttler` 6.8 (package.json, package-lock.json)
- [X] T002 Add `OPERATOR_API_KEY` (required, secret, ≥ 32 chars), `RATE_LIMIT_PER_MINUTE` (1–100000, default 100) and `AUTH_FAILURE_LIMIT_PER_MINUTE` (1–10000, default 20) to src/config/env.schema.ts per data-model.md "Configuration (added)", with unit tests in src/config/env.schema.spec.ts; add both to .env.example (fake dev operator key) and set a random operator key in test/support/create-test-app.ts `testEnv()`
- [X] T003 Add the `Merchant` and `ApiKey` models to prisma/schema.prisma per data-model.md `Merchant` and `ApiKey` (UUID v7 ids, `email` unique, `prefix` unique char(12), `hash` bytea, `(merchantId, id)` index, timestamptz(3), `onDelete: Restrict`) and create the first migration in prisma/migrations/ (`prisma migrate dev --create-only` against the local compose database)
- [X] T004 Run `prisma migrate deploy` against the shared Postgres container in test/setup/containers.global-setup.ts before providing `databaseUrl`; add test/support/merchants.ts with an `onboardMerchant(http, overrides?)` helper that creates a merchant with a unique email through the admin endpoint and returns `{ merchant, key }`

## Phase 2: Foundational (blocking)

- [X] T005 [P] Implement src/modules/merchants/domain/api-key-secret.ts per data-model.md `ApiKeySecret` and research R1 (`generate()`, `parse(value)` returning null for anything off-format, `hash()`, `hint()`, `matches(presentedHash, storedHash | null)` with `timingSafeEqual`, comparing against a fixed dummy hash when nothing is stored), plus merchant.ts, api-key.ts (types, `isActive`) and ports.ts (abstract `MerchantRepository`, `ApiKeyRepository`); unit tests in api-key-secret.spec.ts (format, 256-bit randomness, malformed inputs, hint never contains the secret except its last 4 chars, constant-time match)
- [X] T006 [P] Add error codes `MERCHANT_EMAIL_TAKEN`, `LAST_ACTIVE_KEY`, `API_KEY_REVOKED` (409) to src/shared/errors/error-codes.ts, src/i18n/{en,pt-BR}/errors.json and docs/error-codes.md per data-model.md "Error codes (added)"; make the filter add `WWW-Authenticate: Bearer` to `UNAUTHORIZED` responses (unit test)
- [X] T007 [P] Implement the cursor helper in src/shared/pagination/cursor.ts (research R6: `encodeCursor(id)`, `decodeCursor(value)` → UUID or null, `pageQuerySchema` with `limit` 1–100 default 20 and `cursor` validated through decode, `toPage(rows, limit)` → `{ data, nextCursor }`) with unit tests
- [X] T008 Implement the Prisma repositories in src/modules/merchants/infrastructure/ (research R4, R5, R7, R9): `createMerchantWithKey` (normalized email; `P2002` → `MERCHANT_EMAIL_TAKEN` only for the `merchants` table / email constraint), `findMerchant`, `findKeyByPrefix`, `listKeys(merchantId, cursor, limit)`, `inMerchantLock(merchantId, fn)` (transaction with explicit `maxWait`/`timeout` + `SELECT … FOR UPDATE`), key insert/revoke scoped by `merchant_id`, `touchLastUsed(id)` with the 60 s condition
- [X] T009 Implement src/shared/rate-limit/redis-throttler.storage.ts (research R3: one Lua script with `INCR`, `PEXPIRE` on first hit or when `PTTL` is -1, keys prefixed `rl:`; maps to `{ totalHits, timeToExpire, isBlocked: hits > limit, timeToBlockExpire }` in seconds, minimum 1; skips at once when Redis is not `ready`, 200 ms timeout otherwise, fail open with a throttled warning) with unit tests (blocked at N+1 not N, times ≥ 1, fail open on error/timeout/not ready)
- [X] T010 Implement src/shared/auth/ (research R2, R3, R8): `@Public()`, `@OperatorOnly()`, `@CurrentMerchant()`, `Principal`, abstract `ApiKeyAuthenticator` port, operator key check (constant time), `AuthGuard` (failed-auth limit per IP checked before lookup and incremented on failure, using the storage from T009) and `AuthModule` registering `AuthGuard` then `ThrottlerGuard` as `APP_GUARD`s in one providers array, with `ThrottlerModule.forRootAsync` (`ttl` 60 000 ms, `limit` from config, `getTracker` `key:<apiKeyId>`/`operator`, `generateKey` `rl:<name>:<tracker>`, skip without principal); implement `AuthenticateApiKey` in src/modules/merchants/application/authenticate-api-key.ts (hash → lookup by prefix → `matches` → active → fire-and-forget last-use update) and provide it as `ApiKeyAuthenticator` from src/modules/merchants/merchants.module.ts; import `AuthModule` and `MerchantsModule` in src/app.module.ts; mark `HealthController` and `DiagnosticsController` `@Public()`; add `merchantId`/`apiKeyId` to request logs; unit tests for the guard decisions, tracker/key generation and the use case

## Phase 3: User Story 1 - Operator onboards a merchant (P1) 🎯 MVP

**Goal**: an operator creates a merchant and receives its first key, shown once.

**Independent Test**: onboard, then call `/v1/merchants/me` with the returned key.

- [X] T011 [US1] Implement `OnboardMerchant` in src/modules/merchants/application/onboard-merchant.ts and `POST /v1/admin/merchants` in src/modules/merchants/http/admin-merchants.controller.ts (`@OperatorOnly()`, Zod schema per data-model.md `Merchant.name` and `Merchant.email`, response `{ merchant, apiKey }` per data-model.md "Response shapes"), with unit tests for the use case
- [X] T012 [US1] Add test/merchants.e2e-spec.ts: onboarding 201 (key matches the format and works), duplicate email in any letter case → 409 `MERCHANT_EMAIL_TAKEN`, missing/wrong operator key and merchant key → 401, invalid input → 400 listing every field, stored row has no secret value (only hash and hint)

## Phase 4: User Story 2 - Merchant authenticates every request (P1)

**Goal**: valid keys identify the merchant; every failure is the same 401.

**Independent Test**: `/v1/merchants/me` with valid, missing, malformed, unknown and revoked keys.

- [X] T013 [US2] Implement `GET /v1/merchants/me` in src/modules/merchants/http/merchants.controller.ts (view per data-model.md "Response shapes" `MerchantView`)
- [X] T014 [US2] Extend test/merchants.e2e-spec.ts: own profile with a valid key; missing, malformed, unknown and revoked (set `revoked_at` directly through Prisma, since revoke arrives in US3) keys → identical 401 bodies (except `requestId`/`instance`) with `WWW-Authenticate: Bearer`; health and diagnostics stay public; `lastUsedAt` is set after the first authenticated request (polled with `expect.poll`, since the update is fire-and-forget) and not rewritten within 60 s; 21 failed attempts from one address → the 21st gets 429 even with a valid key

## Phase 5: User Story 3 - Merchant manages its keys (P2)

**Goal**: list (paginated), create, rotate and revoke keys safely.

**Independent Test**: create, rotate, revoke, list; only the replacement works.

- [ ] T015 [US3] Implement `ManageApiKeys` in src/modules/merchants/application/manage-api-keys.ts (list, create, rotate, revoke with the rules of spec FR-008/FR-009 inside `inMerchantLock`) with unit tests on an in-memory repository
- [ ] T016 [US3] Implement src/modules/merchants/http/api-keys.controller.ts (`GET /v1/api-keys` with `pageQuerySchema`, `POST /v1/api-keys`, `POST /v1/api-keys/:id/rotate`, `DELETE /v1/api-keys/:id`; `params.id` validated as UUID; views per data-model.md "Response shapes" `ApiKeyView` and `CreatedApiKey`)
- [ ] T017 [US3] Add test/api-keys.e2e-spec.ts: list newest first without secrets or hashes; pagination with `limit=1` across 3 keys and a bad cursor → 400; create works immediately; rotate kills the old key and returns a working new one; revoke 204 and repeat 204; last active key → 409 `LAST_ACTIVE_KEY`; rotate revoked → 409 `API_KEY_REVOKED`; 20 concurrent rotations of one key, authenticated with a second key → exactly one 201, nineteen 409 `API_KEY_REVOKED`, key count +1; concurrent revocation of the last two keys leaves one active

## Phase 6: User Story 4 - Merchants are isolated (P1)

**Goal**: no cross-merchant reads or writes.

**Independent Test**: merchant A acting on merchant B's key id gets 404 and B is unchanged.

- [ ] T018 [US4] Add test/isolation.e2e-spec.ts: A rotates/revokes B's key id → 404 `RESOURCE_NOT_FOUND`, byte-identical (apart from `requestId`/`instance`) to a random UUID; B's key still works; A's list never contains B's keys; malformed id → 400 on `params.id`

## Phase 7: User Story 5 - Each key is rate limited (P2)

**Goal**: per-key limit (across endpoints) shared across instances, failing open fast. Storage and guards come from T009–T010.

**Independent Test**: limit 5: sixth request → 429 with `Retry-After`; another key unaffected.

- [ ] T019 [US5] Add test/rate-limit.e2e-spec.ts (app with `RATE_LIMIT_PER_MINUTE=5`): requests spread over `/v1/merchants/me` and `GET /v1/api-keys` → the 6th gets 429 `TOO_MANY_REQUESTS` with `Retry-After` ≥ 1; `X-RateLimit-*` headers on authenticated responses (proves guard order); a second key of the same merchant is unaffected; two app instances share the counter
- [ ] T020 [US5] Add the fail-open cases to test/rate-limit.e2e-spec.ts with a dedicated Redis container: paused (`docker pause`) and stopped → authenticated requests still answer 200 within 500 ms each and a warning is logged

## Phase 8: Polish & Cross-Cutting

- [ ] T021 Add test/secrets.e2e-spec.ts using `spawnApp(testEnv({ LOG_LEVEL: 'trace' }))`: onboard, authenticate, a 401 with a well-formed unknown key, an operator call and a rotation; then the full key value, its secret part and the hash (hex and base64) appear in no column of `merchants`/`api_keys` (except the hash column), in no response after creation, and nowhere in stdout/stderr (SC-003)
- [ ] T022 [P] Add Bruno requests in bruno/merchants/ (onboard with a post-response script saving the key, me, list, create, rotate, revoke) and `operatorKey`/`apiKey` variables in bruno/environments/local.bru
- [ ] T023 [P] Record decisions in docs/decisions.md (key format and SHA-256 with dummy-hash compare, protected-by-default guard, per-key limit across endpoints with own Redis storage and fast fail open, failed-auth limit per IP and trust proxy, merchant row lock, UUID v7 + keyset pagination, 404 for foreign ids, idempotency deviation) and update README (roadmap status, merchants quickstart) and specs/README.md
- [ ] T024 Run quickstart.md against the compose stack and the full gate; verify SC-001 and SC-006 (measure auth overhead with 200 sequential requests)

## Dependencies & Execution Order

- Setup (T001–T004) → Foundational (T005–T010) → user stories. T010 needs T008 (repository) and T009 (storage).
- US1 (T011–T012) before US2 (T013–T014). US3 (T015–T017) needs US1. US4 (T018) needs the US3 endpoints. US5 tests (T019–T020) need US3 (`POST /v1/api-keys` for the second key).
- T005 ‖ T006 ‖ T007; T022 ‖ T023.

## Implementation Strategy

MVP = Setup + Foundational + US1 + US2 (a merchant can be onboarded and authenticate). Then US3, US4, US5, polish. One commit per task; gate (lint, typecheck, unit, e2e) before each commit.
