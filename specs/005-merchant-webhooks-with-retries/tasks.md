# Tasks: Merchant Webhooks with Retries

**Input**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/)

Every task ends with lint, typecheck, unit and e2e tests passing and one Conventional Commit.

## Phase 1: Setup

- [X] T001 Add `WebhookEndpoint` and `WebhookDelivery` to `prisma/schema.prisma` and a migration with the CHECKs and indexes of data-model.md (`WebhookEndpoint.status`, `WebhookEndpoint.eventTypes` (`{*}` or 1–5 types), `WebhookDelivery.status`, `WebhookDelivery.attempts`, `WebhookDelivery.lastStatusCode`, `WebhookDelivery.leaseToken`, partial indexes); migration test in `test/migrations.e2e-spec.ts`.
- [X] T002 Add the `WEBHOOK_*` settings to `src/config/env.schema.ts` (`WEBHOOK_SECRET_KEY` 32 bytes base64 and required; `WEBHOOK_ALLOW_HTTP` and `WEBHOOK_ALLOWED_PRIVATE_HOSTS` refused with production; worker enabled, poll interval, concurrency, max in flight per endpoint, time limit, max attempts, retry base and max), `.env.example` (both URL settings off), `docker-compose.yml` (`extra_hosts: host.docker.internal:host-gateway`), and `testEnv()` (worker off, a test key); spec for defaults and refusals.

## Phase 2: Foundational

- [X] T003 [P] Domain functions with unit tests in `src/modules/webhooks/domain/`: event types (`*` or explicit), limits, `checkUrl` (FR-002, research R2), `isBlockedAddress` (all ranges of R2 including IPv4-mapped, NAT64, 6to4, Teredo), `sign`/`signatureHeader` (R6), `nextAttemptDelay` (R5, jitter bounds) and `afterAttempt` (next state).
- [X] T004 [P] `SecretBox` (AES-256-GCM with the endpoint id as AAD, `v1.` format) and secret generation in `src/modules/webhooks/infrastructure/secret-box.ts`, with round-trip, wrong-key, tamper and wrong-endpoint tests.
- [ ] T005 Pass the message correlation id to `EventConsumer.handle(event, tx, meta)` in `src/infrastructure/messaging/event-consumer.ts`; update the summary consumer and tests.

## Phase 3: User Story 1 — register an endpoint and receive signed events (P1)

- [ ] T006 [US1] Endpoint repository (create with the advisory lock and limit, find, list, update with the URL check, soft delete that wipes the secret and cancels pending deliveries, rotate) and the `ManageWebhookEndpoints` use cases, with unit tests; repository e2e for two concurrent creations at 9 endpoints.
- [ ] T007 [US1] HTTP: `WebhookEndpointsController` (create, list, get, update, delete, rotate-secret), Zod schemas, views without secrets, `withoutWebhookSecret` for replays (unit test: no `whsec_` in the stored body), `Cache-Control: no-store`, error codes `WEBHOOK_URL_NOT_ALLOWED` and `WEBHOOK_ENDPOINT_LIMIT` in `en`/`pt-BR` and `docs/error-codes.md`; `test/webhook-endpoints.e2e-spec.ts` (US1 scenarios 1 and 5, US4, PATCH with a blocked URL, replay returns `secret: null` and SC-009, SC-006 for endpoints).
- [ ] T008 [US1] Dispatcher consumer `webhooks.dispatch` (topology entry, inbox transaction, `INSERT … SELECT … FOR SHARE … ON CONFLICT DO NOTHING` for enabled endpoints created at or before the event and subscribed) with unit tests; repository e2e: endpoint created after the event gets nothing, delete during dispatch leaves nothing pending.
- [ ] T009 [US1] `WebhookSender` (URL re-check, own agent with a safe `lookup`, `remoteAddress` check, no redirects, one overall `AbortSignal.timeout`, drained body ≤ 64 KiB, external abort) with unit tests against a local server, including a byte-trickling receiver.
- [ ] T010 [US1] Delivery repository: claim (free slots only, lease + token, `SKIP LOCKED`, at most N in flight per endpoint across instances, enabled endpoints only, joined with URL and secret) and `recordAttempt` (guarded by token and `status = 'pending'`, attempts computed in SQL); repository e2e: two claimers over the same due rows send each once, a late result with an expired token changes nothing, the per-endpoint cap holds.
- [ ] T011 [US1] `WebhookWorker`: slot pool, poll and refill, per-attempt log line (ids, attempt, result, duration, correlation id; no URL or secret), shutdown (1 s wait, then abort), with unit tests; check the total shutdown time in the shutdown e2e.
- [ ] T012 [US1] `test/webhook-delivery.e2e-spec.ts`: signed delivery verified with the contract's `verify` (SC-002, tamper fails), event type filter and `*`, merchant isolation, SC-001 latency, SC-003 triple dispatch, disabled endpoint pauses and resumes, deleted endpoint cancels, rotated secret signs the next attempt.

## Phase 4: User Story 2 — retries and dead deliveries (P1)

- [ ] T013 [US2] `test/webhook-retries.e2e-spec.ts`: fails twice then succeeds (same event id and body, growing delays), always fails → dead after exactly max attempts with the last status, timeout counts as failure, redirect not followed, SC-005 slow endpoint with a steady flow does not delay another, SC-007 blocked address (by name and by IP literal) never called with the settings off, SC-008 restart during an attempt (spawned app killed).

## Phase 5: User Story 3 — inspect and resend (P2)

- [ ] T014 [US3] Deliveries API: `GET /v1/webhook-endpoints/:id/deliveries`, `GET /v1/webhook-deliveries/:id`, `POST /v1/webhook-deliveries/:id/retry` (`WEBHOOK_DELIVERY_NOT_RETRYABLE`), with unit tests and e2e (resend dead and delivered, pending → 409, other merchant or deleted endpoint → 404).

## Phase 6: Polish

- [ ] T015 Retention job: finished deliveries older than 30 days in batches of 1,000, and pending deliveries of deleted endpoints canceled; unit and e2e tests.
- [ ] T016 [P] `test/support/receiver-cli.mjs` and Bruno requests `bruno/webhooks/*.bru`; run the collection.
- [ ] T017 Decisions in `docs/decisions.md` (secrets encrypted with AAD, URL policy and SSRF at delivery time, database-driven delivery instead of broker delays, slots and per-endpoint cap, lease tokens, signature format, backoff, dead deliveries as the dead-letter queue, soft delete, `*` subscriptions, advisory lock for the limit, any port); README (roadmap 005, webhook sequence diagram, verifying signatures, endpoints, layout); `specs/README.md`.
- [ ] T018 Run quickstart.md against the compose stack and the full gate; record the results; stop the stack.

## Dependencies & Execution Order

- T001 → T002 → T003, T004, T005 (parallel) → T006 → T007 → T008 → T009 → T010 → T011 → T012 → T013 → T014 → T015 → T016, T017 → T018.
- US2 relies on the worker from US1; US3 relies on deliveries existing.

## Implementation Strategy

MVP is US1 (signed delivery with the worker). US2 adds proofs of the retry path already built in T010–T011. US3 adds the merchant-facing recovery.
