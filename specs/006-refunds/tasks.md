# Tasks: Refunds

**Input**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

Every task ends with lint, typecheck, unit and e2e tests passing and one Conventional Commit.

## Phase 1: Setup

- [X] T001 Add `Refund` and the changes of data-model.md to `prisma/schema.prisma` and two migrations (enum values cannot be used in the transaction that adds them, data-model.md): `prisma/migrations/<ts>_refunds/migration.sql` (enum values, columns, table, indexes) and `<ts+1>_refund_checks/migration.sql` (every CHECK that mentions `refunded`, with `payments_authorized_fields_check` and `payments_captured_fields_check` dropped and added again), covering: `Refund.amount`, `Refund.currency`, `Refund.status`, `Refund.reason`, `Refund.failureCode` (with `failed_at`), `Refund.succeededAt`, `Refund.leaseToken`, `Refund.attempts`, `Refund.requestedAmount`, unique `(merchant_id, idempotency_key)`, the partial indexes; `Payment.status` (`refunded`), `Payment.refundedAmount` and `Payment.refundedAt` with their CHECKs; `PaymentEvent.type` (`refunded`), `PaymentEvent.refundId` and `PaymentEvent.amount` (set exactly for `refunded`); `PaymentSummaryEntry.refundedAmount`; `FakeProviderOperation.operation` (`refund`), `outcome` and `declineCode`; `webhook_event_types_valid` with the four new types and 1 to 9 explicit types. Extend `test/migrations.e2e-spec.ts` with the new CHECKs.
- [X] T002 Add the `REFUND_*` settings of data-model.md to `src/config/env.schema.ts` (base ≤ max), `.env.example` and `testEnv()` in `test/support/create-test-app.ts` (worker off by default in tests); spec for defaults and refusals (`REFUND_MAX_ATTEMPTS` at least 2).

## Phase 2: Foundational

- [X] T003 [P] Move `nextAttemptDelay` from `src/modules/webhooks/domain/backoff.ts` to `src/shared/retry/backoff.ts` (with its tests) and import it from webhooks; no behavior change.
- [X] T004 [P] Payment domain in `src/modules/payments/domain/`: `refunded` status and history type, `refundedAmount`/`refundedAt` on `Payment` and the snapshot, state machine action `refund` (only from `captured`; adds the amount; `captured → refunded` with `refundedAt` when it reaches the amount; history type always `refunded`, also for `captured → captured`), `replayStatus` accepting `refunded` entries and `replayRefundedAmount`; history view gains `refundId` and `amount`. Update the repository mapping in `prisma-payment.repository.ts` so `apply` writes `refunded_amount`, `refunded_at`, and the entry's `refund_id`/`amount`. Update `specs/006-refunds/contracts/payment-event.schema.json` (types, statuses, `refundedAmount`, `refundedAt`) and point `payment-domain-event.spec.ts` at it. Summary parsing in `src/modules/payment-summary/summary-entry.ts`: `refunded` status and `refundedAmount` (0 when absent), so it never dead-letters `payment.refunded`. Unit tests for every transition (6 states × 4 actions), the history type of partial refunds, replay, and the summary parsing.
- [X] T005 [P] Refund domain in `src/modules/payments/domain/refund.ts` and `refund-domain-event.ts`: `Refund`, reasons, failure codes, `refundableAmount(payment, pendingSum)`, `requestedAmount(request, refundable)` (R2 errors), `finishRefund` outcome mapping (R5), `RefundSnapshot`, `buildRefundEventRecord` (aggregate `refund`, sequence 1 and 2); unit tests.
- [X] T006 Simulated provider refunds in `src/modules/fake-provider/`: tokens `pm_test_refund_declined`, `pm_test_refund_unavailable`, `pm_test_refund_timeout` (authorize like success), `FakeProviderService.refund` (requires a succeeded capture; looks the key up again inside the per-payment section before the provider-side total guard; behavior by the authorization's payment method; recorded outcome replayed by key), store support for `refund`; unit tests for each behavior and for the repeat-by-key rule. Add `PaymentProvider.refund` to `src/modules/payments/domain/ports.ts` and implement it in `provider-client.ts` (time limit, retries of unavailable only, logs), with unit tests.

## Phase 3: User Story 1 — refund all or part of a captured payment (P1) 🎯 MVP

- [X] T007 [US1] `RefundRepository` port and `src/modules/payments/infrastructure/prisma-refund.repository.ts`: `reserve` (inside `withLocked`: existing refund by idempotency key compared on payment, `requested_amount` and reason (research R7), sum pending, `INSERT … ON CONFLICT DO NOTHING` with the request's lease, outbox `refund.created`), `finish` (payment lock + refund guarded by `status = 'pending' AND lease_token`, apply R5 outcomes with history entry and outbox records), `reschedule`/`giveUp` for unknown outcomes (same guard; give up only after `unavailable`), `findById`, `listForPayment`. Repository e2e in `test/refunds-repository.e2e-spec.ts`.
- [X] T008 [US1] Use cases `src/modules/payments/application/create-refund.ts` (reserve → call → finish, answers `{ refund, finished }`; any error after the reservation is logged and answered as the pending refund) and `finish-refund.ts` (outcome mapping shared with the worker), with unit tests on in-memory ports (`src/modules/payments/testing/`), including a finish that throws busy (`202 pending`) and a final timeout that stays pending.
- [ ] T009 [US1] HTTP in `src/modules/payments/http/`: `POST /v1/payments/:id/refunds` (`@Idempotent({ required: true })`, Zod schema for `amount` and `reason`, `201`/`202` set with `@Res({ passthrough: true })`), refund view, payment view with `refundedAmount`/`refundedAt`; `REFUND_EXCEEDS_REFUNDABLE` in `src/shared/errors/error-codes.ts`, `src/i18n/{en,pt-BR}/errors.json` and `docs/error-codes.md`; `PAYMENT_INVALID_TRANSITION` details accept `refund`. e2e `test/refunds.e2e-spec.ts`: partial then full refund, omitted amount, above refundable, every non-captured state, validation errors, a refund on another merchant's payment (`404`, SC-006), SC-003 timing, SC-004 replay of the history.

## Phase 4: User Story 2 — concurrent refunds (P1)

- [ ] T010 [US2] `test/refund-concurrency.e2e-spec.ts`: 20 concurrent refunds of 10% (exactly 10 succeed, 10 get `409`, payment `refunded`, provider has 10 refunds) repeated 20 times (SC-001); a refund of the whole amount (explicit) and a partial refund at once (exactly one succeeds).

## Phase 5: User Story 3 — retries never refund twice (P1)

- [ ] T011 [US3] e2e in `test/refunds.e2e-spec.ts`: same key replayed (sequential ×10 and concurrent ×10, SC-005), same key with another amount (`422 IDEMPOTENCY_KEY_MISMATCH`), the same key on another payment (`422`), the refund-row guard after the idempotency record is removed (same refund), a `202` replayed as `202`, missing key (`400 IDEMPOTENCY_KEY_REQUIRED`), provider repeat returns the recorded refund (one provider operation per refund).

## Phase 6: User Story 4 — declines, outages and timeouts (P1)

- [ ] T012 [US4] `src/modules/payments/application/refund-worker.ts`: claim due pending refunds with a lease (`FOR UPDATE SKIP LOCKED`, conditions repeated on the updated row), call and finish them, backoff from `src/shared/retry/backoff.ts`, fail with `provider_unavailable` after `REFUND_MAX_ATTEMPTS` only when the last outcome was `unavailable` (a final timeout stays pending at the longest wait), 1 s shutdown wait, `REFUND_WORKER_ENABLED`; unit tests.
- [ ] T013 [US4] `test/refund-retries.e2e-spec.ts` in an isolated stack with the worker on and short settings: declined (`201 failed`, amount released and refundable again), timeout (`202 pending` then `succeeded` with one provider refund, SC-002), unavailable (`pending`, then `failed provider_unavailable` after the last attempt, amount released), a pending refund holds its amount against a concurrent full refund, a restart while pending finishes it.

## Phase 7: User Story 5 — list and read refunds (P2)

- [ ] T014 [US5] `GET /v1/payments/:id/refunds` (newest first, cursor pagination) and `GET /v1/refunds/:id` with use case `list-refunds.ts`; e2e for listing, paging, reading, and `404` for another merchant's payment and refund and for unknown ids (SC-006).

## Phase 8: User Story 6 — events, summary and webhooks (P2)

- [ ] T015 [US6] Summary: `refunded_amount` stored per entry and `refundedAmount` per group in the summary read and view (`src/modules/payment-summary/`); webhooks: four new types in `WEBHOOK_EVENT_TYPES`, explicit list of 1 to 9 types (Zod schema and SQL function, with a test), `webhooks.dispatch` binds `refund.*` in `src/infrastructure/messaging/topology.ts`; unit tests; e2e `test/refund-events.e2e-spec.ts` in an isolated stack: `refund.created`, `refund.succeeded`, `payment.refunded` received signed by a webhook receiver and the summary showing the refunded amount (SC-007).

## Phase 9: Polish

- [ ] T016 [P] Bruno requests `bruno/refunds/*.bru` (partial, full, too much, declined, list, get); run the collection.
- [ ] T017 Decisions in `docs/decisions.md` (reserve-call-finish without a lock during the provider call, pending amounts count as reserved, `202` and background completion, giving up after the last attempt, payment stays `captured` until fully refunded, refund as its own aggregate and events, refund tokens, provider-side guard, shared backoff, giving up only after a definite "unavailable", `202` after any failure once reserved, payment event version 1 with new enum values); README (roadmap 006, refund sequence diagram, endpoints, layout); `specs/README.md`.
- [ ] T018 Run quickstart.md against the compose stack and the full gate; record the results; stop the stack.

## Dependencies & Execution Order

- T001 → T002 → T003, T004, T005 (parallel) → T006 → T007 → T008 → T009 → T010 → T011 → T012 → T013 → T014 → T015 → T016, T017 → T018.
- US2 and US3 rely on the endpoint of US1; US4's worker relies on the finish step of T007–T008; US6 relies on the events written in T007.

## Implementation Strategy

MVP is US1 (refunds with a definite provider answer). US2 and US3 prove the money guarantees already built into the reservation and the idempotency key. US4 adds the background completion; US5 and US6 make refunds visible to the merchant and their systems.
