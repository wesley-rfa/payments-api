# Implementation Plan: Transactional Outbox and Domain Events

**Branch**: `004-outbox-and-domain-events` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

Every payment creation and transition now records a domain event in `outbox_events`, in the same transaction as the change and its history entry. An in-process relay claims waiting events with a short `FOR UPDATE SKIP LOCKED` lease, publishes them to a RabbitMQ topic exchange with `mandatory` and publisher confirms outside any transaction, then marks them published: delivery is at least once and several instances share the work. A first consumer, the payment summary, deduplicates with an inbox table in the same transaction as its effect, retries failures through a delay queue (transient database errors without using attempts) and parks poison messages in a dead-letter queue. Merchants read the summary at `GET /v1/payment-summary`. The request id travels with the event as the message's correlation id.

Research decisions (revised after a blind review): [research.md](./research.md).

## Technical Context

- **Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM.
- **Primary Dependencies**: NestJS 12.7, Prisma 7.10, amqplib 2.4 (recovering connection), `@nestjs/schedule`. No new packages.
- **Storage**: PostgreSQL 19. `payment_events.sequence` with backfill; new tables `outbox_events`, `processed_events`, `payment_summary_entries`.
- **Messaging**: RabbitMQ 4: exchange `payments.events` (topic); queues `payments.summary`, `payments.summary.retry`, `payments.summary.dlq`.
- **Testing**: Vitest unit and e2e. Relay and consumers are **off** in the shared test environment; each 004 e2e file gets its own database and its own RabbitMQ container (research R9).
- **Performance Goals**: published within 2 s at p95 (SC-003); 100 waiting events drained within 10 s after an outage (SC-002).
- **Constraints**: an event exists if and only if its change committed; at-least-once; consumers idempotent and order-independent; a poison message never blocks others; shutdown within the 20 s watchdog.
- **Scale/Scope**: new `src/infrastructure/messaging/`, `src/infrastructure/outbox/`, `src/shared/context/`, `src/modules/payment-summary/`; repository changes in payments; 1 endpoint, 3 tables, ~6 test files.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Status | How |
|---|---|---|
| I. Simulated money, real engineering | Pass | Real outbox, broker, confirms, retries and DLQ; no real money |
| II. Clean module boundaries | Pass | Payments write events through their repository. The summary module learns about payments only from events, never from their tables. The messaging and outbox infrastructure knows nothing about payments beyond the event envelope |
| III. Correct money and state | Pass | Amounts are integer minor units in events and in the summary; the sequence comes from the history entry taken under the row lock |
| IV. Idempotency and reliable events | Pass | Outbox in the same transaction (R1), relay with `SKIP LOCKED` and confirms (R4), inbox in the same transaction as the effect (R6), by hand |
| V. Consistent, internationalized API | Pass, with a note | `/v1/payment-summary`; event payloads untranslated. The summary is a fixed-size aggregate, so not paginated (R7) |
| VI. Secure and isolated by default | Pass | Summary rows filtered by the caller's merchant; events carry `merchantId`; isolation e2e |
| VII. Observable and operable | Pass | Request id propagated as the message correlation id and logged by relay and consumers (R3); logs for relay rounds and consumer retries and dead-lettering with event id and type; settings validated at startup; DLQ with a documented redrive |
| VIII. Tested against real infrastructure | Pass | Outage, restart, duplicates, two relays and poison messages tested on real PostgreSQL and RabbitMQ |
| Workflow and quality gates | Pass | Spec → plan → tasks → blind reviews → PR → squash |

Post-design re-check: passing.

## Project Structure

### Documentation (this feature)

```text
specs/004-outbox-and-domain-events/
├── spec.md, plan.md, research.md, data-model.md, quickstart.md
├── contracts/payment-event.schema.json, contracts/openapi.yaml
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
prisma/
├── schema.prisma                                    # PaymentEvent.sequence, OutboxEvent, ProcessedEvent, PaymentSummaryEntry
└── migrations/<ts>_outbox_and_events/migration.sql  # + sequence backfill and CHECKs by hand
src/
├── config/env.schema.ts                             # + OUTBOX_*, EVENT_CONSUMERS_ENABLED, CONSUMER_*
├── shared/context/request-context.ts                # AsyncLocalStorage with the request id
├── shared/http/request-id.middleware.ts             # runs the request inside the context
├── infrastructure/rabbitmq/rabbitmq.connection.ts   # + onConnected(fn)
├── infrastructure/messaging/
│   ├── topology.ts                                  # exchange + per-consumer queues, assertTopology(channel)
│   ├── managed-channel.ts                           # confirm channel: open with time limit, listeners, reopen with backoff
│   ├── event-publisher.ts                           # publish(messages) with mandatory + per-message confirm
│   ├── event-consumer.ts                            # base: subscribe, inbox transaction, retry/DLQ, stop
│   └── messaging.module.ts
├── infrastructure/outbox/
│   ├── outbox.repository.ts                         # claim, markPublished, markFailed, release, purge
│   ├── outbox.relay.ts                              # rounds (R4)
│   ├── outbox.purge.ts                              # retention (R8)
│   └── outbox.module.ts
├── modules/payments/
│   ├── domain/payment-snapshot.ts                   # toPaymentSnapshot (HTTP view and events)
│   ├── domain/payment-domain-event.ts               # event types + buildPaymentEventRecord
│   ├── infrastructure/prisma-payment.repository.ts  # + sequence, outbox row in create and apply
│   └── http/views.ts                                # toPaymentView = toPaymentSnapshot
└── modules/payment-summary/
    ├── payment-summary.consumer.ts                  # extends the consumer base (R7)
    ├── payment-summary.repository.ts
    ├── payment-summary.controller.ts                # GET /v1/payment-summary
    └── payment-summary.module.ts
test/
├── support/isolated-stack.ts                        # own database (migrated) + own RabbitMQ container
├── support/event-tap.ts                             # private queue bound to payments.events
├── outbox.e2e-spec.ts                               # SC-001, SC-003, SC-006, reconciliation event
├── outbox-outage.e2e-spec.ts                        # SC-002 (paused broker), SC-004 (SIGKILL + restart)
├── payment-summary.e2e-spec.ts                      # US3, SC-005, SC-008, SC-009, order, concurrent copies
├── event-consumer-dlq.e2e-spec.ts                   # SC-007, retry then success, transient errors
└── migrations.e2e-spec.ts                           # extended
```

**Structure Decision**: The outbox relay and the messaging primitives live in `infrastructure/`, because they are payment-agnostic and feature 005 reuses them. The summary is a module of its own that depends only on the event envelope.

## Key Design Notes

- **Writing events:** `PrismaPaymentRepository.create` inserts payment, history entry (sequence 1) and outbox row in its `$transaction`. `apply()` reads `max(sequence)` for the payment (row lock held), inserts the history entry with `+1` and the outbox row built from the updated payment. `buildPaymentEventRecord(payment, entry, previousStatus)` lives in the domain; the repository adds the id, the correlation id from `RequestContext` and the aggregate columns. `MemoryPayments` (unit test helper) mirrors the sequence.
- **Relay round** (R4): connected? → claim (one `UPDATE … RETURNING` with a 30 s lease) → `publisher.publish(messages)` → per outcome one `UPDATE` (published / failed with backoff / released). `runOnce()` returns counts, for tests and logs.
- **Publisher:** owns a `ManagedChannel` (confirm channel). On every open it asserts the topology. `publish()` sends each message with `mandatory: true` and its own confirm callback; a `return` event marks that message failed (`NO_ROUTE`); a 5 s limit fails what is still pending as `timeout`. Results are per message, so concurrent calls never mix.
- **Consumer base:** `EventConsumer` subclasses give `name`, `patterns` and `handle(event, tx)`. On `onConnected` it opens a `ManagedChannel`, asserts the topology, sets `prefetch(CONSUMER_PREFETCH)` and consumes; on an unexpected channel close it reopens with backoff unless stopping. Per message: parse the JSON envelope (`version`, `id`, `type` required) → inbox transaction → ack. On error: classify (transient = `isBusyError` or a Prisma connection error) and republish to `.retry` (same or next attempt) or `.dlq`, wait for the confirm, then ack; if the republish fails, `nack(requeue)`.
- **Summary:** upsert `payment_summary_entries` guarded by `sequence`; the GET groups by currency and status for the merchant. Amount sums are `BIGINT` mapped to number; above `Number.MAX_SAFE_INTEGER` the endpoint fails (out of scope).
- **Correlation id:** `RequestContext` (AsyncLocalStorage) is entered by the request-id middleware; outbox rows store it; the publisher sets `correlationId`; the consumer logs it.
- **Shutdown:** `beforeApplicationShutdown` in relay and consumers: stop flag, wait ≤ 2 s for in-flight work, close channels (R8).
- **Tests:** `testEnv()` disables relay and consumers; `isolated-stack.ts` provides a migrated database and a RabbitMQ container per 004 file, where they are enabled with fast settings (poll 20 ms, retry base 50 ms, backoff cap 500 ms).
