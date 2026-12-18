# Tasks: Payment State Machine and Fake Provider

**Input**: Design documents from `specs/003-payment-state-machine-and-fake-provider/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/openapi.yaml, quickstart.md

**Tests**: Required by the constitution (VIII): unit tests beside the code, e2e tests on real PostgreSQL.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [X] T001 Extend prisma/schema.prisma and create the migration `payment_lifecycle` (`prisma migrate dev --create-only`):
  - `PaymentStatus` gains `authorized`, `captured`, `failed`, `canceled`.
  - `Payment` gains the fields of data-model.md `Payment.paymentMethod`, `Payment.providerReference`, `Payment.failureCode`, `Payment.authorizedAt`, `Payment.capturedAt`, `Payment.failedAt`, `Payment.canceledAt`.
  - New models `PaymentEvent` (`@@map("payment_events")`, enum `PaymentEventType` → `payment_event_type`) per data-model.md `PaymentEvent.*`, index `(paymentId, id)`; and `FakeProviderOperation` (`@@map("fake_provider_operations")`) per data-model.md `FakeProviderOperation.*`.
  - By hand: `CHECK` on `payments.failure_code`, `fake_provider_operations.operation`, `.outcome` (with `declined` only for `authorize`) and `.decline_code` (research R8), and the backfill `INSERT INTO payment_events … SELECT … FROM payments` (research R3).
  - A second migration `payment_state_checks` with the status ⇔ fields `CHECK`s of data-model.md "Consistency CHECKs" (research R8: they need the enum values committed first).
  - Extend test/migrations.e2e-spec.ts: new tables exist; the code and consistency CHECKs reject bad rows; the backfill test of research R9 (second database, migrations up to 002, insert payments, apply the rest, one `created` event per payment with `occurred_at = created_at`).
- [X] T002 [P] Add `PROVIDER_TIMEOUT_MS` (100–30000, default 2000), `PROVIDER_MAX_RETRIES` (0–5, default 2), `FAKE_PROVIDER_LATENCY_MS` (0–5000, default 50) and `DATABASE_POOL_MAX` (2–100, default 10) to src/config/env.schema.ts with the cross-field checks of data-model.md "Configuration" (time budget below 15 s; latency below the time limit); pass `max: DATABASE_POOL_MAX` in src/infrastructure/prisma/prisma.service.ts; update `.env.example`, docker-compose.yml if it lists variables, and the env schema unit tests (defaults pass; each violated rule is reported)

## Phase 2: Foundational (blocking)

- [X] T003 [P] Add error codes `PAYMENT_INVALID_TRANSITION` (409, params `currentStatus`, `action`) and `PROVIDER_UNAVAILABLE` (503) to src/shared/errors/error-codes.ts, src/i18n/{en,pt-BR}/errors.json and docs/error-codes.md; add optional `retryAfterSeconds` to `AppException` and set `Retry-After` in src/shared/errors/problem-details.filter.ts (research R6); the busy `SERVICE_UNAVAILABLE` thrown by the merchants repository gets `retryAfterSeconds: 1`; unit tests
- [X] T004 [P] Implement src/modules/payments/domain/payment-state-machine.ts (research R1, data-model.md state table): `PaymentAction` (`confirm`, `capture`, `cancel`), `assertCanTransition(status, action)`, `transition(payment, outcome, now)` returning the changed fields and a `NewPaymentEvent`; extend src/modules/payments/domain/payment.ts with the new statuses and fields and add src/modules/payments/domain/payment-event.ts; unit tests for the full 5 × 3 matrix (allowed and rejected, error params), each outcome setting exactly its `…At` field and `failureCode`, and SC-004 (folding the events of every allowed path reproduces the final status)
- [X] T005 Move `isBusyError` from src/modules/merchants/infrastructure/prisma-api-key.repository.ts to src/infrastructure/prisma/prisma-errors.ts (keep its unit tests, update imports) and teach it the pg-pool checkout timeout (`timeout exceeded when trying to connect`, found anywhere in the error's cause chain; confirm the real shape with an e2e that exhausts a 2-connection pool); extend src/modules/payments/domain/ports.ts (`PaymentRepository.withLocked(merchantId, id, fn)`, `listEvents(merchantId, paymentId, cursor, limit)`; port `PaymentProvider` with `authorize`, `capture`, `void` returning `{ outcome: 'succeeded' | 'declined', declineCode?, reference }` or throwing `ProviderUnavailableError`); in src/modules/payments/infrastructure/prisma-payment.repository.ts: `create` also inserts the `created` event in one transaction (unique-violation catch and read-back outside the transaction, plan "Create path"), `withLocked` runs plan "Transition flow" with `TRANSITION_TRANSACTION_OPTIONS` (lock_timeout 3 s, `FOR UPDATE` filtered by merchant, update + event insert, busy → `SERVICE_UNAVAILABLE` with `Retry-After: 1`), `toPayment` maps the new fields; extend test/payments-repository.e2e-spec.ts (create writes the event; `withLocked` serializes two concurrent callers; a thrown error rolls back both writes; another merchant's id → not found; lock timeout → 503; pool exhausted (app with `DATABASE_POOL_MAX` 2) → 503, not 500); keep the 50-concurrent-create test of payments-idempotency.e2e-spec.ts green

## Phase 3: User Story 1 - Confirm with authorize or decline (P1) 🎯 MVP

- [X] T006 [US1] Implement the fake provider module (research R4, plan "Timeout/Flaky simulation"): src/modules/fake-provider/test-tokens.ts (the token list of data-model.md "Test payment method tokens"), fake-provider.repository.ts (insert `ON CONFLICT (idempotency_key) DO NOTHING` then read back), fake-provider.service.ts (`authorize(key, payment, token)` returning the recorded payment method too, `capture(key, paymentRef)`, `void(key, paymentRef)` with `FAKE_PROVIDER_LATENCY_MS`; recorded-outcome replay; void with no successful authorization = recorded success with no effect; refusals of research R4 as `ProviderRejectedError`, never recorded; `failNextCalls(operation, n, mode)` with `unavailable` or `timeout`), its own `PrismaClient` + `PrismaPg` pool (`max` 5, closed on shutdown; plan "Two pools"), fake-provider.module.ts; unit tests per token and e2e test/fake-provider.e2e-spec.ts (same key twice → one row and the same outcome; concurrent calls with one key → one row; a second authorize with another token returns the first token; void without authorization succeeds and blocks a later authorize; each refusal)
- [X] T007 [US1] Implement src/modules/payments/infrastructure/provider-client.ts (the `PaymentProvider` adapter over the fake provider: idempotency keys `<paymentId>:authorize|capture|void`, time limit via `Promise.race` with the late result's errors swallowed, retries of unavailable answers only with 100 ms × 2^n backoff, `PROVIDER_UNAVAILABLE` with `retryAfterSeconds: 1` after the last attempt, logs with attempt count) with unit tests using a fake provider and fake timers (success; decline; flaky → success on retry; always unavailable → error after `retries + 1` attempts; timeout → error after one attempt with no retry)
- [X] T008 [US1] Implement src/modules/payments/application/confirm-payment.ts (inside `withLocked`: `assertCanTransition(status, 'confirm')`, `provider.authorize`, `transition` with `authorized` + reference or `failed` + failure code, store the `paymentMethod` the provider returned) and the HTTP layer: `confirmPaymentSchema` (`paymentMethod` from the token list, strict object) in src/modules/payments/http/schemas.ts, `POST /v1/payments/:id/confirm` (`@HttpCode(200)`, `@Idempotent()`) in payments.controller.ts, new fields in views.ts (not `providerReference`), wire `PaymentProvider` and `FakeProviderModule` in payments.module.ts; update the full-body assertion of test/payments.e2e-spec.ts for the new fields; unit tests for the use case and schema
- [X] T009 [US1] Write test/payment-lifecycle.e2e-spec.ts for confirm: success → `authorized` with `authorizedAt`; declined and insufficient funds → `failed` with `failureCode` and `failedAt`; missing/unknown token or a card number → `400` and unchanged; confirm of a non-pending payment → `409 PAYMENT_INVALID_TRANSITION` with the current status in the detail; unknown id → `404`; replay with an idempotency key

## Phase 4: User Story 2 - Provider outages (P1)

- [X] T010 [US2] Write test/payment-provider.e2e-spec.ts (e2e config with `PROVIDER_TIMEOUT_MS` 300 and latency 10 ms): unavailable → `503` with `Retry-After: 1`, payment `pending`, no history entry, no provider row; flaky → `authorized` and one provider row; timeout → `503` and `pending`, then a second confirm with another token → `authorized`, `paymentMethod` `pm_test_timeout`, exactly one authorize row (SC-002); timeout then cancel → `canceled` and one void row with effect (spec US2 scenario 5); capture and void that time out (`failNextCalls(…, 'timeout')`) → `503`, still `authorized`, then a retry → the recorded outcome with one row (spec US2 scenario 6); a confirm with an idempotency key that got `503` can be retried with the same key

## Phase 5: User Story 3 - Capture and cancel (P1)

- [X] T011 [US3] Implement src/modules/payments/application/capture-payment.ts and cancel-payment.ts (cancel from `pending` and from `authorized` both call `void`, FR-008), endpoints `POST /v1/payments/:id/capture` and `/cancel` (`@HttpCode(200)`, `@Idempotent()`, no body), with unit tests for both use cases
- [ ] T012 [US3] Extend test/payment-lifecycle.e2e-spec.ts: capture of authorized → `captured`; cancel of pending (one void row with no effect) and of authorized (one void row) → `canceled`; every rejected pair of spec US3 scenario 4 → `409` with payment and history unchanged (SC-003); capture and cancel with the provider unavailable (`failNextCalls(…, 'unavailable')`) → `503` with `Retry-After` and still `authorized`

## Phase 6: User Story 4 - Concurrency (P1)

- [ ] T013 [US4] Write test/payment-concurrency.e2e-spec.ts: 20 concurrent captures → one `200`, nineteen `409`, one capture row, one `captured` event (SC-001, repeated 20 times in a loop over fresh payments); capture and cancel at once → one wins and the final state matches the winner; 10 concurrent confirms → one authorize row and one `authorized` event; SC-007 with an app using `DATABASE_POOL_MAX` 4: 8 concurrent transitions on one payment and 8 on different payments → every answer is `200`, `409` or `503`, never `500`

## Phase 7: User Story 5 - History (P2)

- [ ] T014 [US5] Implement src/modules/payments/application/list-payment-events.ts and `GET /v1/payments/:id/events` (`pageQuerySchema`, oldest first, `PaymentEventView`); test/payment-events.e2e-spec.ts: created → authorized → captured in order with from/to statuses; failed entry carries `failureCode`; pagination with a cursor; rejected transitions and outages add nothing; SC-004 (folding the history reproduces the status for every payment touched in the suite)
- [ ] T015 [US5] Extend test/isolation.e2e-spec.ts: confirm, capture, cancel and events of another merchant's payment answer exactly like an unknown id and change nothing

## Phase 8: Polish & Cross-Cutting

- [ ] T016 [P] Add Bruno requests in bruno/payments/ (confirm success and decline, capture, cancel, timeout then retry, events) and run the collection against the compose stack
- [ ] T017 Record decisions in docs/decisions.md (state machine table; row lock across the provider call and its cost; two connection pools; pool and lock waits answer 503; history in the same transaction and backfill; fake provider as a separate module with its own memory, cancel always voids, recorded payment method; consistency CHECKs in a second migration; retry transient errors only, never timeouts, within a request; Retry-After on Problem Details; CHECK instead of enums for codes); update README (roadmap 003, lifecycle diagram, quickstart lines, Bruno) and specs/README.md
- [ ] T018 Run quickstart.md against the compose stack and the full gate; record SC-005 and the concurrent-capture result in quickstart.md; stop the stack

---

## Dependencies & Execution Order

- T001 → everything. T002, T003, T004 in parallel after T001. T005 after T003 and T004.
- US1 (T006–T009) after T005. US2 (T010) after US1. US3 (T011–T012) after US1. US4 (T013) after US3. US5 (T014–T015) after US3.
- Polish after all stories.

## Implementation Strategy

MVP is US1 (confirm with authorize/decline). Then US2 and US3 make the lifecycle complete and safe; US4 proves the locking; US5 exposes the history that every earlier story already writes.
