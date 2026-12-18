# Implementation Plan: Create Payment with Idempotency

**Branch**: `002-create-payment-with-idempotency` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

This feature adds the payments module and the idempotency layer.

- **Payments**: a merchant creates a payment (integer minor units, `BRL`/`USD`/`EUR`) that starts `pending`, reads it by id and lists its payments with keyset pagination.
- **Idempotency** (hand-written, constitution IV): an interceptor opted into with `@Idempotent()`. A PostgreSQL table with a unique `(scope, key)` decides which request owns a key, in one `INSERT … ON CONFLICT` statement. Duplicates arriving at the same time poll until the owner finishes and then replay its result. Only 2xx results are stored, with API key secrets withheld.
- **Double protection**: payments also carry `UNIQUE (merchant_id, idempotency_key)`, so a crash between the payment commit and the idempotency record cannot produce a second payment.
- **Existing endpoints**: the four write endpoints of feature 001 accept the same header (optional), closing the deviation recorded in decision 027.

Research decisions: [research.md](./research.md).

## Technical Context

- **Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM.
- **Primary Dependencies**: NestJS 12.7, Prisma 7.10, Zod 4, `@nestjs/i18n`; new: `@nestjs/schedule` 12 (purge job).
- **Storage**: PostgreSQL 19, new tables `payments` and `idempotency_keys` (one migration). Redis is not involved.
- **Testing**: Vitest 4 unit and e2e (Supertest, Testcontainers). Concurrency tests with 50 parallel requests.
- **Target Platform / Project Type**: unchanged (Linux container, REST API).
- **Performance Goals**: replay p95 < 50 ms locally (SC-005): one auth lookup, one claim statement, one read.
- **Constraints**:
  - At most one payment per merchant and idempotency key, under concurrency and after crashes.
  - No API key secret stored in idempotency records; no stored bodies in logs.
  - Waiting duplicates hold no database connection between polls.
- **Scale/Scope**: 1 new module (~15 files), 1 shared layer (~8 files), 3 endpoints, 2 tables, ~6 test files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| I. Simulated money, real engineering | Pass | No card or customer data; `pending` payments only |
| II. Clean module boundaries | Pass | `src/modules/payments/{domain,application,infrastructure,http}`; domain has no framework imports; idempotency is a cross-cutting layer in `src/shared/idempotency/` |
| III. Correct money and state | Pass | `BIGINT` minor units with `CHECK`, ISO 4217 code with `CHECK`; `pending` is set by the domain; no transitions yet (003) |
| IV. Idempotency and reliable events | Deviation (justified) | Every write endpoint accepts `Idempotency-Key`; concurrent duplicates get the original result (R3); hand-written. Exception: replays of responses with a new API key withhold the secret (VI wins over IV). Events/outbox: feature 004 |
| V. Consistent, internationalized API | Pass (OpenAPI generation in 007, decision 019) | `/v1`, cursor pagination, 3 new codes in `en`/`pt-BR`, `contracts/openapi.yaml` |
| VI. Secure and isolated by default | Pass | Merchant-scoped queries, isolation e2e for payments, secrets withheld from stored responses (R7), keys scoped per caller |
| VII. Observable and operable | Pass | Logs carry `idempotencyKey` and `replayed`; stale completions logged |
| VIII. Tested against real infrastructure | Pass | Claim races, takeover, expiry and 50 concurrent requests on real PostgreSQL |
| Workflow and quality gates | Pass | Spec → plan → tasks → blind reviews → PR → squash |

Post-design re-check: passing. The plan input listed Redis for idempotency keys; PostgreSQL is used instead (R1, recorded in `docs/decisions.md`). This is a technology choice inside the constitution's constraints, not a principle deviation.

## Project Structure

### Documentation (this feature)

```text
specs/002-create-payment-with-idempotency/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md
├── contracts/openapi.yaml
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
prisma/
├── schema.prisma                                  # + Payment, IdempotencyRecord, enums
└── migrations/<timestamp>_payments_and_idempotency/migration.sql   # + CHECK constraints by hand
src/
├── shared/idempotency/
│   ├── fingerprint.ts                             # canonical JSON + SHA-256
│   ├── idempotency.store.ts                       # abstract IdempotencyStore (port) + types
│   ├── prisma-idempotency.store.ts                # claim / find / complete / release / purge
│   ├── idempotent.decorator.ts                    # @Idempotent({ required, stored }), @IdempotencyKeyHeader()
│   ├── idempotency-key.schema.ts                  # header validation (Zod)
│   ├── idempotency.interceptor.ts                 # claim → wait/replay/mismatch → run → complete/release
│   ├── idempotency-purge.job.ts                   # @Interval purge of expired records
│   └── idempotency.module.ts                      # APP_INTERCEPTOR, store, purge job
├── modules/payments/
│   ├── domain/money.ts, payment.ts, ports.ts
│   ├── application/create-payment.ts, get-payment.ts, list-payments.ts
│   ├── infrastructure/prisma-payment.repository.ts
│   ├── http/payments.controller.ts, schemas.ts, views.ts
│   └── payments.module.ts
└── modules/merchants/http/*.controller.ts         # + @Idempotent({ stored: withoutSecret })
test/
├── idempotency-store.e2e-spec.ts                  # claim races, takeover, token, purge
├── payments.e2e-spec.ts                           # create, validation, read, list
├── payments-idempotency.e2e-spec.ts               # replay, mismatch, release, scope, expiry, crash, 50 concurrent
├── merchants-idempotency.e2e-spec.ts              # 001 endpoints with the header
└── isolation.e2e-spec.ts, secrets.e2e-spec.ts     # extended
```

**Structure Decision**: Idempotency lives in `src/shared/` next to auth and rate limiting because every module's write endpoints use it. It depends only on the authenticated principal, not on any module.

## Key Design Notes

- **Interceptor registration**: `IdempotencyModule` registers `IdempotencyInterceptor` as `APP_INTERCEPTOR`; it does nothing on handlers without `@Idempotent()` metadata.
- **Sequence**: validate header → compute fingerprint → `claim` → (owner) run handler → on success `complete(token, res.statusCode, JSON.stringify(stored(body)))` inside the stream (`mergeMap`, failure logged), on a known error (`HttpException`) `release(token)` and rethrow, on an unknown error keep the lock (R4). Non-owner: `find` → `null` → claim again; `422` on fingerprint mismatch; replay on `completed`; poll on `in_progress` (R3); the whole loop shares one 10 s budget.
- **Handlers return Promises**: Nest only watches client disconnects for Observable handlers, so complete/release always run.
- **Replay**: set `Idempotent-Replayed: true`, return the stored body (`undefined` for 204); the status Nest set from `@HttpCode` equals the stored one, because only that handler's 2xx results are stored. The interceptor still sets `res.status(stored)` explicitly.
- **Completion failure**: if `complete` throws or matches no row, the response is still sent and a warning is logged; the stale lock expires after 60 s and R5 prevents a duplicate payment.
- **Payment creation**: `CreatePayment.execute(merchantId, idempotencyKey, input)` → repository `create`; on `P2002` for `payments_merchant_id_idempotency_key_key`, load the existing payment and compare fields (R5).
- **BigInt**: Prisma returns `bigint` for `amount`; the mapper converts with `Number()` (always within safe range by the `CHECK`).
- **Tests manipulating time**: e2e tests set `expires_at` / `locked_at` in the past with SQL instead of waiting.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| IV: replays of key creation, rotation and onboarding return `key: null`, not the original result | VI: only hashes of API keys are stored; keeping the secret for replays would store it | Encrypting the secret for 24 h adds a second secret to manage and still stores a recoverable key; open question 10 asks the owner |

The constitution deviation of feature 001 (decision 027) is closed by this feature.
