# Implementation Plan: Payment State Machine and Fake Provider

**Branch**: `003-payment-state-machine-and-fake-provider` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

A `pending` payment now moves through its lifecycle:

- **Transitions**: confirm (`→ authorized | failed`), capture (`authorized → captured`) and cancel (`pending | authorized → canceled`). The rules live in one pure domain table (R1).
- **Serializing**: each transition locks the payment row (`SELECT … FOR UPDATE` with `lock_timeout`), checks the rule on the locked row, calls the provider, and writes the new state plus a history entry in the same transaction (R2, R3).
- **Fake provider**: a separate module that plays an external provider. It has its own table, an idempotency key per payment action, and behaviors chosen by test payment method tokens (R4).
- **Provider calls**: wrapped in a time limit, with bounded retries of "unavailable" answers only (R5). Outages leave the payment unchanged and answer `503 PROVIDER_UNAVAILABLE` with `Retry-After` (R6).
- **History**: `payment_events`, with a `created` entry for every payment (backfilled) and one entry per transition, readable through `GET /v1/payments/:id/events`.

Research decisions: [research.md](./research.md).

## Technical Context

- **Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM.
- **Primary Dependencies**: NestJS 12.7, Prisma 7.10, Zod 4, `@nestjs/i18n`. No new packages.
- **Storage**: PostgreSQL 19. Changes:
  - `payments`: new columns and four new enum values;
  - new tables `payment_events` and `fake_provider_operations`;
  - one migration with a backfill.
- **Testing**: Vitest 4 unit and e2e (Supertest, Testcontainers). Concurrency tests with 20 parallel requests. Provider behaviors driven by tokens; the provider time limit is lowered in e2e config.
- **Target Platform / Project Type**: unchanged (Linux container, REST API).
- **Performance Goals**: create → confirm → capture in under 2 s locally (SC-005). Each provider call takes `FAKE_PROVIDER_LATENCY_MS` (50 ms by default).
- **Constraints**:
  - one transition per state under concurrency;
  - no second provider effect for one payment action;
  - outages never change the payment;
  - no card data accepted.
- **Scale/Scope**: payments module extended (~10 files), new fake-provider module (~6 files), 4 endpoints, 2 tables, ~5 test files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| I. Simulated money, real engineering | Pass | Provider is a simulated adapter; only test tokens are accepted; no card data |
| II. Clean module boundaries | Pass | The domain state machine has no framework imports; payments reach the provider only through the `PaymentProvider` port; the fake provider owns its own table and never reads payments tables |
| III. Correct money and state | Pass | All changes go through `transition()`; invalid ones get `PAYMENT_INVALID_TRANSITION`; row lock per payment and concurrency tests (R2) |
| IV. Idempotency and reliable events | Pass (events in 004) | Transitions accept `Idempotency-Key`; the provider is idempotent per payment action; history is written in the same transaction. The outbox arrives in 004 |
| V. Consistent, internationalized API | Pass (OpenAPI generation in 007) | `/v1`, cursor pagination for history, 2 new codes in `en`/`pt-BR`, `Retry-After` on `503`, `contracts/openapi.yaml` |
| VI. Secure and isolated by default | Pass | All reads and locks filter by `merchant_id`; isolation e2e for the new endpoints; tokens validated against a fixed list |
| VII. Observable and operable | Pass | Logs carry payment id, action, from and to status, provider attempt count and outcome; config validated at startup |
| VIII. Tested against real infrastructure | Pass | Row locks, concurrency and provider memory tested on real PostgreSQL; full 5 × 3 transition matrix in unit tests |
| Workflow and quality gates | Pass | Spec → plan → tasks → blind reviews → PR → squash |

Post-design re-check: passing.

## Project Structure

### Documentation (this feature)

```text
specs/003-payment-state-machine-and-fake-provider/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md
├── contracts/openapi.yaml
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
prisma/
├── schema.prisma                                   # Payment fields, PaymentEvent, FakeProviderOperation, enums
├── migrations/<timestamp>_payment_lifecycle/migration.sql      # + code CHECKs and created-event backfill by hand
└── migrations/<timestamp>_payment_state_checks/migration.sql   # status ⇔ fields CHECKs (needs the new enum values committed)
src/
├── config/env.schema.ts                            # + PROVIDER_TIMEOUT_MS, PROVIDER_MAX_RETRIES, FAKE_PROVIDER_LATENCY_MS, DATABASE_POOL_MAX
├── infrastructure/prisma/prisma.service.ts, prisma-errors.ts   # pool max; isBusyError (moved, + pool checkout timeout)
├── shared/errors/app.exception.ts, problem-details.filter.ts   # + retryAfterSeconds → Retry-After
├── modules/payments/
│   ├── domain/payment.ts                           # + new fields and statuses
│   ├── domain/payment-state-machine.ts             # transition table + transition()
│   ├── domain/payment-event.ts                     # PaymentEvent model
│   ├── domain/ports.ts                             # + PaymentProvider port, lock-and-transition repository method
│   ├── application/confirm-payment.ts, capture-payment.ts, cancel-payment.ts, list-payment-events.ts
│   ├── infrastructure/prisma-payment.repository.ts # + created event on create, withLocked(), events page
│   ├── infrastructure/provider-client.ts           # PaymentProvider adapter: time limit, retries, backoff
│   └── http/payments.controller.ts, schemas.ts, views.ts   # + confirm/capture/cancel/events
└── modules/fake-provider/
    ├── fake-provider.service.ts                    # authorize / capture / void by idempotency key and token
    ├── fake-provider.repository.ts                 # fake_provider_operations
    ├── test-tokens.ts                              # the token list and behaviors
    └── fake-provider.module.ts
test/
├── payment-lifecycle.e2e-spec.ts                   # confirm, capture, cancel, invalid transitions
├── payment-provider.e2e-spec.ts                    # unavailable, flaky, timeout then retry, one effect per action
├── payment-concurrency.e2e-spec.ts                 # 20 captures, capture vs cancel, 10 confirms
├── payment-events.e2e-spec.ts                      # history, pagination, replay-to-state, backfill
└── isolation.e2e-spec.ts, migrations.e2e-spec.ts   # extended
```

**Structure Decision**: The fake provider is its own module, so it can be swapped for a real adapter without touching the payments domain. The adapter that adds the time limit and retries lives in payments' infrastructure, because those are the client's rules, not the provider's.

## Key Design Notes

- **Transition flow** (`withLocked(merchantId, id, fn)` in the repository, with `TRANSITION_TRANSACTION_OPTIONS`: `maxWait 2 s`, `timeout 15 s`, `lockTimeoutMs 3 s`; research R5):
  1. lock the row filtered by merchant (no row → `RESOURCE_NOT_FOUND`);
  2. `fn(payment)` is the use case: check the rule with `assertCanTransition()`, call the provider if needed, then `transition()` returns the new fields and the event;
  3. update and insert the event, then commit.

  A provider outage throws `AppException('PROVIDER_UNAVAILABLE', {}, { retryAfterSeconds: 1 })` *before* any write. The transaction rolls back and nothing changes.

  A lock wait over `lockTimeoutMs`, a transaction timeout or a pool checkout timeout is mapped to `503 SERVICE_UNAVAILABLE` with `Retry-After: 1`. This reuses `isBusyError`, which moves to `src/infrastructure/prisma/prisma-errors.ts` and learns the pg-pool checkout error. The merchants repository gets the same `Retry-After`.
- **Two pools:** `PrismaService` gets `max: DATABASE_POOL_MAX`. The fake provider builds its own `PrismaClient` with a `PrismaPg` adapter (`max: 5`) and closes it on shutdown, because the provider writes while a transition holds a payments connection (research R2).
- **Create path:** `create` inserts the payment and its `created` event in one `$transaction`. The unique-violation catch and the read-back of the existing payment stay *outside* the transaction, because a failed insert aborts the transaction (`25P02`).
- **Provider answers:** authorize returns `{ outcome, declineCode?, reference, paymentMethod }`, and the payment stores the returned `paymentMethod`. Refusals throw `ProviderRejectedError`, which the use cases do not catch (`500`, logged).
- **Provider memory across a rollback**: the fake provider records operations in its own short transaction, outside the payment transaction. A rolled-back payment change therefore keeps the provider's record, which is exactly how an external provider behaves. The next attempt replays it.
- **Timeout simulation**: for `pm_test_timeout` the provider records the authorization, then delays only the first answer for that key by `PROVIDER_TIMEOUT_MS + 500 ms`. It uses an unref'd timer, so shutdown is not delayed.
- **Flaky simulation**: an in-memory attempt counter per idempotency key inside the fake provider. A restart resets it, which is harmless.
- **Time limit**: `Promise.race` between the call and a timer. The late answer of a timed-out call is ignored, and its errors are caught so they do not become unhandled rejections.
- **Views**: `PaymentView` gains `paymentMethod`, `failureCode` and the four `…At` fields. `providerReference` stays internal.
- **Idempotency**: `@Idempotent()` on the three transition endpoints (optional key, fixed `@HttpCode(200)`).
- **Testing provider failures on capture/void**: the fake provider exposes `failNextCalls(operation, n, mode)` with `mode` `unavailable` or `timeout`, for tests only (module-internal; not reachable over HTTP).
- **Existing tests**: test/payments.e2e-spec.ts asserts the full payment body and gains the new fields. Replays stored by feature 002 before a deploy keep the old body shape for up to 24 hours, which is acceptable for a new optional field set.

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| Row lock held during the provider call | One transition per state with no intermediate state or lease recovery | Optimistic versioning would call the provider twice under contention and let a capture race a void at the provider (R2) |
| A second connection pool for the fake provider | The provider writes while a transition holds a payments connection; one shared pool deadlocks at pool-size concurrency | Writing provider memory in the payment transaction would roll it back with the payment, and the provider would forget what it did (R4) |
