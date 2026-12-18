# Implementation Plan: Merchants and API Keys

**Branch**: `001-merchants-and-api-keys` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

This feature adds the first business module. The operator onboards merchants with an operator key from the configuration. Merchants authenticate every request with a test-mode API key (`sk_test_…`) and can list (cursor-paginated), create, rotate and revoke their keys.

- **Storage**: only a SHA-256 hash of each key is kept, and keys are compared in constant time.
- **Protected by default**: authentication is a global guard; routes opt out explicitly.
- **Rate limiting**: limits apply per key, through `@nestjs/throttler` with our own atomic Redis storage, and the service fails open if Redis is down.
- **Concurrency**: key changes are serialized per merchant with a row lock, so a merchant never loses its last active key.
- **Isolation**: tenant isolation is proven by e2e tests.

Research decisions: [research.md](./research.md).

## Technical Context

- **Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM.
- **Primary Dependencies**: NestJS 12.7, `@nestjs/throttler` 6.8 (new), Prisma 7.10, `ioredis` 6, Zod 4, `@nestjs/i18n` 1.0.
- **Storage**:
  - PostgreSQL 19: first tables, `merchants` and `api_keys`, created by the first Prisma migration.
  - Redis 8.12: rate-limit counters.
- **Testing**: Vitest 4 (unit and e2e), Supertest and Testcontainers, with migrations applied in the e2e global setup.
- **Target Platform**: unchanged from 000 (Linux container, Docker Compose).
- **Project Type**: web service (REST API).
- **Performance Goals**: authentication adds less than 20 ms at p95 locally (SC-006): one indexed lookup plus a hash.
- **Constraints**:
  - No key values or hashes in responses after creation, nor in logs.
  - Identical 401 for every authentication failure.
  - Identical 404 for foreign and non-existent identifiers.
- **Scale/Scope**: 1 module (~20 source files), 6 endpoints, 2 tables, ~8 test files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| I. Simulated money, real engineering | Pass | Test-mode keys only (`sk_test_`); no payment data yet |
| II. Clean module boundaries | Pass | `src/modules/merchants/{domain,application,infrastructure,http}`; the domain imports only `node:crypto` |
| III. Correct money and state | Pass (n/a money) | Key state `active → revoked` is changed only through application services |
| IV. Idempotency and reliable events | Deviation (scheduled) | Write endpoints have no `Idempotency-Key` yet; feature 002 builds the idempotency layer and applies it to these endpoints. No domain events are needed yet. See Complexity Tracking |
| V. Consistent, internationalized API | Pass (OpenAPI generation deferred to 007, decision 019) | `/v1`, Problem Details, 3 new catalog codes in `en`/`pt-BR`, cursor pagination on the list; `contracts/openapi.yaml` is the hand-written design contract |
| VI. Secure and isolated by default | Pass | Global auth guard (opt-out), SHA-256 + `timingSafeEqual` on every path, per-key rate limit, failed-auth limit per IP, isolation e2e tests, operator key validated at startup |
| VII. Observable and operable | Pass | `merchantId` and `apiKeyId` in request logs; rate-limit storage errors logged |
| VIII. Tested against real infrastructure | Pass | e2e on real Postgres (row locks, migrations) and Redis (Lua script, fail open); concurrency test with 20 parallel rotations |
| Workflow and quality gates | Pass | Spec → plan → tasks → blind reviews → PR → squash |

Post-design re-check: passing with the deviation listed in Complexity Tracking, which is recorded in `docs/decisions.md`.

## Project Structure

### Documentation (this feature)

```text
specs/001-merchants-and-api-keys/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md
├── contracts/openapi.yaml
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
prisma/
├── schema.prisma                         # + Merchant, ApiKey
└── migrations/<timestamp>_merchants_and_api_keys/migration.sql
src/
├── modules/merchants/
│   ├── domain/
│   │   ├── api-key-secret.ts             # generate / parse / hash / hint / matches (constant time)
│   │   ├── merchant.ts, api-key.ts       # types and invariants
│   │   └── ports.ts                      # MerchantRepository, ApiKeyRepository (abstract classes)
│   ├── application/
│   │   ├── onboard-merchant.ts
│   │   ├── manage-api-keys.ts            # list / create / rotate / revoke
│   │   └── authenticate-api-key.ts
│   ├── infrastructure/
│   │   ├── prisma-merchant.repository.ts
│   │   └── prisma-api-key.repository.ts  # merchant row lock, scoped queries
│   ├── http/
│   │   ├── admin-merchants.controller.ts
│   │   ├── merchants.controller.ts       # GET /v1/merchants/me
│   │   ├── api-keys.controller.ts
│   │   ├── schemas.ts, views.ts
│   └── merchants.module.ts
├── shared/
│   ├── auth/                             # decorators, Principal, ApiKeyAuthenticator port, operator key, AuthGuard, AuthModule (both guards, in order)
│   ├── pagination/cursor.ts              # encode/decode, page helper
│   └── rate-limit/                       # RedisThrottlerStorage (Lua, fail open), throttler options
test/
├── merchants.e2e-spec.ts                 # onboarding, profile, auth failures
├── api-keys.e2e-spec.ts                  # list/create/rotate/revoke, pagination, concurrency
├── isolation.e2e-spec.ts                 # cross-merchant attempts
├── rate-limit.e2e-spec.ts                # limit 5 across endpoints, Retry-After, per-key, failed-auth limit, fail open
├── secrets.e2e-spec.ts                   # no key or hash in storage hints, responses, logs
└── support/merchants.ts                  # onboard helper
```

**Structure Decision**: This is the first module under `src/modules/`. Cross-cutting auth, pagination and rate limiting go under `src/shared/` because every later module uses them.

## Key Design Notes

- **Guard order**: `AuthModule` registers both `APP_GUARD`s in one `providers` array, `AuthGuard` first, then `ThrottlerGuard`. The throttler therefore tracks the authenticated key. Public routes have no principal and are skipped. An e2e test proves the order: authenticated responses carry `X-RateLimit-*`. `AuthGuard` depends on the `ApiKeyAuthenticator` port, which `MerchantsModule` provides.
- **Failed-auth limit**: `AuthGuard` checks `authfail:<ip>` before any lookup and increments it on failure (research R3).
- **401 shape**: The filter adds `WWW-Authenticate: Bearer` to every `UNAUTHORIZED` response. Detail text is generic.
- **Transactions**: `ManageApiKeys` calls repository methods that run inside `prisma.$transaction(async (tx) => …)`. The first statement of each transaction is the merchant row lock (`$queryRaw … FOR UPDATE`).
- **Not found vs forbidden**: every key query includes `merchant_id`, so a foreign id is simply "not found". No separate authorization check is needed, and a check cannot be forgotten.
- **Email uniqueness**: the email is normalized before insert. Prisma error `P2002` maps to `MERCHANT_EMAIL_TAKEN` only when it concerns the `merchants` table or the email constraint (research R9).
- **Migrations in tests**: the global setup runs `npx prisma migrate deploy` with `DATABASE_URL` set to the container URL before providing it to the tests.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| IV: write endpoints without `Idempotency-Key` in 001 | The idempotency layer (Redis + Postgres, concurrent duplicates) is the core of feature 002 and is built once for all modules | Building a partial version here would duplicate 002. Until then: creating or rotating twice creates two keys, and revoking twice is already a no-op |
