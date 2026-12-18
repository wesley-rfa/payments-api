# Implementation Plan: Refunds

**Branch**: `006-refunds` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

A merchant refunds a captured payment, fully or partially, one or more times. A refund is created in a short transaction that holds the payment's row lock: it checks the state and the refundable amount (captured minus succeeded and pending refunds), inserts the refund as `pending`, which reserves its amount, and writes `refund.created` to the outbox. The provider is then called outside any transaction, with the refund id as its idempotency key; a second short transaction under the same lock records the outcome: `succeeded` (the payment's `refundedAmount` grows, the payment moves to `refunded` when nothing is left, a `refunded` history entry and `payment.refunded` are written) or `failed` (the reservation is released). When the provider is unavailable or late, the refund stays `pending` (`202`) and a database-driven retry worker finishes it later with backoff, then fails it with `provider_unavailable` after the last attempt. Refund events flow through the outbox to the summary and to webhooks.

Research decisions: [research.md](./research.md). Data model: [data-model.md](./data-model.md). Contracts: [openapi.yaml](./contracts/openapi.yaml), [refund-event.schema.json](./contracts/refund-event.schema.json).

## Technical Context

- **Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM.
- **Primary Dependencies**: NestJS 12.7, Prisma 7.10, `@nestjs/schedule`, the feature 002 idempotency interceptor, the feature 003 provider client and simulated provider, the feature 004 outbox and consumers, the feature 005 dispatcher. No new packages.
- **Storage**: PostgreSQL 19; new table `refunds`; `payments` gains `refunded_amount` and `refunded_at`; enum values `refunded` for payment status and history type; `payment_events` gains `refund_id` and `amount`; `payment_summary_entries` gains `refunded_amount`; the simulated provider records `refund` operations.
- **Messaging**: refund events (`refund.*`) on the existing `payments.events` exchange; `webhooks.dispatch` also binds `refund.*`.
- **Testing**: Vitest unit and e2e against real PostgreSQL and RabbitMQ (Testcontainers); a concurrency test of 20 refunds; the retry worker in an isolated stack.
- **Performance Goals**: refund and read in under 1 s on the local stack (SC-003); a late refund finished in under 10 s on test settings (SC-002).
- **Constraints**: never refund more than captured under any concurrency (SC-001); never two provider refunds for one refund (FR-006); the payment row lock is never held during a provider call.
- **Scale/Scope**: refunds live inside the payments module (they change the payment in the same transaction); 3 endpoints; 1 table; ~6 test files.

## Constitution Check

| Principle | Status | How |
|---|---|---|
| I. Simulated money, real engineering | Pass | Reservation, provider idempotency, background completion and reconciliation-safe retries, as a real PSP needs |
| II. Clean module boundaries | Pass | Refund rules (refundable amount, refund state, payment `refund` transition, history replay) are plain domain functions; summary and webhooks learn about refunds only from events |
| III. Correct money and state | Pass | Integer minor units; payment row lock serializes refunds; CHECKs keep `refunded_amount` between 0 and the amount and `status = refunded` only when equal; `captured → refunded` goes through the state machine |
| IV. Idempotency and reliable events | Pass | `Idempotency-Key` required; refund id is the provider key; events written in the same transaction through the outbox |
| V. Consistent, internationalized API | Pass | `/v1`, cursor pagination, Problem Details, 1 new code in `en` and `pt-BR` |
| VI. Secure and isolated by default | Pass | Every query filtered by merchant; foreign ids answer `404` like unknown ids |
| VII. Observable and operable | Pass | One log line per provider attempt with refund, payment, attempt and outcome; settings validated; worker stops cleanly |
| VIII. Tested against real infrastructure | Pass | e2e with real PostgreSQL and RabbitMQ, concurrency repeated runs |
| Workflow and quality gates | Pass | Spec → plan → tasks → blind reviews → PR → squash |

## Project Structure

```text
prisma/schema.prisma                                    # Refund; Payment, PaymentEvent, summary, provider op changes
prisma/migrations/<ts>_refunds/migration.sql            # + CHECKs and partial index by hand
src/config/env.schema.ts                                # REFUND_* settings
src/shared/retry/backoff.ts                             # nextAttemptDelay moved from webhooks (shared)
src/modules/fake-provider/                              # refund operation, 3 tokens
src/modules/payments/
├── domain/
│   ├── refund.ts                  # Refund, reasons, failure codes, refundable amount
│   ├── refund-domain-event.ts     # refund.* event records
│   ├── payment-state-machine.ts   # + action refund, captured → captured | refunded, replay
│   ├── payment.ts, payment-event.ts, payment-snapshot.ts   # refundedAmount, refundedAt, `refunded`
│   └── ports.ts                   # RefundRepository, PaymentProvider.refund
├── application/
│   ├── create-refund.ts           # reserve, call, finish
│   ├── finish-refund.ts           # apply a provider outcome (shared by request and worker)
│   ├── refund-worker.ts           # background attempts
│   └── list-refunds.ts            # list and get
├── infrastructure/
│   ├── prisma-refund.repository.ts
│   └── provider-client.ts         # + refund
└── http/ (refunds.controller.ts, schemas, views)
src/modules/payment-summary/                            # refunded amount per group, `refunded` status
src/modules/webhooks/                                   # refund event types; dispatch binds refund.*
src/i18n/{en,pt-BR}/errors.json                         # REFUND_EXCEEDS_REFUNDABLE
test/refunds.e2e-spec.ts, test/refund-concurrency.e2e-spec.ts, test/refund-retries.e2e-spec.ts, test/refund-events.e2e-spec.ts
```

## Complexity Tracking

None.
