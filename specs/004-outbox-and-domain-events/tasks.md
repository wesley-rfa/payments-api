# Tasks: Transactional Outbox and Domain Events

**Input**: Design documents from `specs/004-outbox-and-domain-events/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/payment-event.schema.json, contracts/openapi.yaml, quickstart.md

**Tests**: Required by the constitution (VIII): unit tests beside the code, e2e tests on real PostgreSQL and RabbitMQ.

## Format: `[ID] [P?] [Story] Description`

---

## Phase 1: Setup

- [X] T001 Extend prisma/schema.prisma and create the migration `outbox_and_events`:
  - `PaymentEvent.sequence` per data-model.md `payment_events.sequence`, with the backfill of research R2 written by hand before `SET NOT NULL`.
  - New models `OutboxEvent`, `ProcessedEvent` and `PaymentSummaryEntry` per data-model.md `outbox_events.*`, `processed_events.*` and `payment_summary_entries.*`.
  - The CHECKs of data-model.md, written by hand.
  - Extend test/migrations.e2e-spec.ts: the new tables exist, the CHECKs reject bad rows, and the backfill numbers existing history 1..n per payment with `created` first (separate database, as in 003).
- [X] T002 [P] Settings and test environment:
  - Add the settings of data-model.md "Settings" to src/config/env.schema.ts (with a `booleanString(defaultValue)` helper) and .env.example, with unit tests.
  - `testEnv()` in test/support/create-test-app.ts sets `OUTBOX_RELAY_ENABLED=false` and `EVENT_CONSUMERS_ENABLED=false`, and so does every `spawnApp` env in existing tests.
  - Write test/support/isolated-stack.ts per research R9: a migrated database on the shared PostgreSQL container and a RabbitMQ container, plus the env with fast settings.
- [X] T003 [P] Request context: src/shared/context/request-context.ts (AsyncLocalStorage holding the request id, `currentRequestId()`), with the request-id middleware running `next()` inside it; unit tests.

## Phase 2: Foundational

- [X] T004 Domain: src/modules/payments/domain/payment-snapshot.ts (`toPaymentSnapshot`, reused by `toPaymentView`) and src/modules/payments/domain/payment-domain-event.ts (event type per history type, `buildPaymentEventRecord`, `toEnvelope(record)` per contracts/payment-event.schema.json). Unit tests check the envelope's required fields and values.
- [X] T005 Repository writes events:
  - In src/modules/payments/infrastructure/prisma-payment.repository.ts, `create` and `apply()` write the sequence and the outbox row with the correlation id (research R1, R2).
  - `PaymentEvent` gains `sequence`; src/modules/payments/testing/memory-payments.spec-helper.ts mirrors it.
  - Extend test/payments-repository.e2e-spec.ts: each history entry has exactly one outbox row with the same type and sequence; a rolled-back `withLocked` leaves neither; the correlation id is stored.
- [X] T006 Messaging primitives:
  - `RabbitMqConnection.onConnected(fn)`.
  - src/infrastructure/messaging/: `topology.ts`, `managed-channel.ts` and `event-publisher.ts`, per research R5 and plan "Publisher" (`mandatory`, per-message confirm, `NO_ROUTE` and timeout results, 5 s channel-open limit), plus messaging.module.ts.
  - Unit tests with a fake channel: per-message results, a return marks that message failed, the time limit fails what is pending, reopening after a close, and `onConnected` runs now and after each reconnect while catching errors.

## Phase 3: User Story 1 - Every change produces exactly one event (P1)

- [X] T007 [US1] Implement src/infrastructure/outbox/outbox.repository.ts, outbox.relay.ts and outbox.module.ts:
  - claim with a lease, then mark published, failed with backoff (capped at `OUTBOX_MAX_BACKOFF_MS`, `last_error` truncated) or released, per research R4;
  - the loop, with an immediate round after a full batch, and `runOnce()`;
  - start in `onApplicationBootstrap`; stop in `beforeApplicationShutdown`, waiting at most 2 s;
  - logs of published and failed counts with event ids and correlation ids.

  Unit tests of the round's bookkeeping with a fake publisher and repository.
- [X] T008 [US1] Write test/support/event-tap.ts and test/outbox.e2e-spec.ts, using the isolated stack:
  - create, confirm and capture publish `payment.created`, `.authorized` and `.captured` with sequences 1–3, `messageId` = event id, `correlationId` = the request's `X-Request-Id`, persistent, and the envelope fields;
  - every history entry in the file's database has exactly one outbox row with the same type and sequence; invalid-transition `409`s and outage `503`s add none; a reconciliation (decision 045) adds exactly one (SC-001);
  - publish latency at p95 is under 2 s over 50 changes (SC-003);
  - with the app's relay stopped, two `OutboxRelay` instances loop `runOnce()` concurrently over 1,000 inserted rows: the tap receives exactly 1,000 messages with distinct ids, and every row is published (SC-006);
  - a message with no queue bound (a type nobody consumes) is not marked published.
- [X] T009 [US1] Write test/outbox-outage.e2e-spec.ts, using the isolated stack:
  - with the broker paused while 100 changes are made, the requests succeed and no row is published or counted as an attempt; after unpausing, all 100 are published within 10 s (SC-002);
  - a spawned app with the relay disabled makes changes and is killed with `SIGKILL`; a second spawned app with the relay enabled publishes them (SC-004).

## Phase 4: User Story 2 - Consumers tolerate duplicates (P1)

- [X] T010 [US2] Implement src/infrastructure/messaging/event-consumer.ts per research R5, R6 and plan "Consumer base":
  - subscription through `onConnected`, with a reopen after an unexpected channel close;
  - prefetch;
  - envelope check;
  - the inbox transaction, and the ack after commit;
  - the retry and DLQ republish on a confirm channel with copied properties, then the ack; transient errors keep their attempt number; `nack` if the republish fails;
  - stop in `beforeApplicationShutdown`, waiting at most 2 s.

  Unit tests: the retry, DLQ and transient decisions, the headers and properties, a duplicate committing without the effect.

## Phase 5: User Story 3 - Payment summary (P2)

- [X] T011 [US3] Implement src/modules/payment-summary/ per research R7 and contracts/openapi.yaml: the consumer `payments.summary`, the repository (the sequence-guarded upsert, and the merchant's grouped query), `GET /v1/payment-summary`, and the module wired in app.module.ts. Add the queue to `topology.ts`. Unit tests of the mapping from event to entry.
- [X] T012 [US3] Write test/payment-summary.e2e-spec.ts, using the isolated stack:
  - payments in several statuses and currencies show up with the right counts and amounts (waiting until they settle, at most 5 s);
  - a capture moves a payment from `authorized` to `captured`;
  - an empty merchant gets `{ data: [] }`;
  - two merchants see only their own rows (SC-008);
  - publishing every event of a payment three more times straight to the exchange leaves the summary unchanged (SC-005);
  - one payment's events published in reverse order give the right summary and never a negative row (SC-009);
  - an update event for a payment whose `created` was never seen counts the payment in its current status.

  Repository-level: two concurrent handler calls with one event id apply once.

## Phase 6: User Story 4 - Failing messages (P2)

- [X] T013 [US4] Write test/event-consumer-dlq.e2e-spec.ts, using the isolated stack:
  - a malformed message reaches `payments.summary.dlq` after `CONSUMER_MAX_ATTEMPTS`, with `x-attempt`, `x-error` and the original `messageId`, while 100 valid events are processed meanwhile (SC-007);
  - a message whose processing fails once (a test hook on the consumer) is processed once and is not dead-lettered;
  - a transient error (simulated busy database) does not use up attempts.

## Phase 7: Polish & Cross-Cutting

- [X] T014 [P] Implement src/infrastructure/outbox/outbox.purge.ts (research R8) with unit tests. E2E: old published rows and old inbox rows are deleted, and unpublished rows are kept.
- [X] T015 [P] Add the Bruno request bruno/payments/15-payment-summary.bru, and run the collection against the compose stack.
- [X] T016 Record decisions in docs/decisions.md:
  - outbox in the same transaction, aggregate-agnostic;
  - per-payment sequence;
  - envelope, snapshot and correlation id;
  - relay with a lease, `mandatory` and confirms, in-process;
  - topology, retry queue, DLQ and transient errors;
  - inbox;
  - summary from per-payment state;
  - tests with isolated stacks;
  - retention and the shutdown budget.

  Update the README (roadmap 004, an event-flow sequence diagram, the summary endpoint, DLQ redrive, layout) and specs/README.md.
- [X] T017 Run quickstart.md against the compose stack and the full gate; record the results in quickstart.md; stop the stack.

---

## Dependencies & Execution Order

- T001 comes before everything else. T002 and T003 run in parallel after T001.
- T004 runs after T001. T005 runs after T003 and T004. T006 runs after T002.
- US1:
  - T007 runs after T005 and T006.
  - T008 and T009 run after T007.
- US2: T010 runs after T006.
- US3:
  - T011 runs after T010.
  - T012 runs after T011 and T007.
- US4: T013 runs after T011.
- Polish comes after all the stories.

## Implementation Strategy

The MVP is US1: events are recorded and published. US2 and US3 add the first idempotent consumer and make it visible. US4 hardens it. Feature 005 reuses the outbox, the publisher, the consumer base and the topology for webhooks.
