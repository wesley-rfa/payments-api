# Implementation Plan: Merchant Webhooks with Retries

**Branch**: `005-merchant-webhooks-with-retries` | **Date**: 2026-12-18 | **Spec**: [spec.md](./spec.md)

## Summary

Merchants register webhook endpoints (HTTPS, private addresses blocked) and get a per-endpoint signing secret, stored encrypted with AES-256-GCM. A second consumer of the feature 004 events, the dispatcher, turns each payment event into one delivery per subscribed endpoint, inside its inbox transaction. A database-driven worker claims due deliveries with a lease and `SKIP LOCKED`, at most two per endpoint per round, signs each body with `t=…,v1=HMAC-SHA-256`, sends it with a time limit and no redirects through a DNS lookup that refuses blocked addresses, and records the result: delivered on 2xx, otherwise retried with exponential backoff and jitter, then dead after the maximum attempts. Merchants manage endpoints, rotate secrets, list deliveries and resend dead ones through `/v1/webhook-endpoints` and `/v1/webhook-deliveries`.

Research decisions: [research.md](./research.md). Data model: [data-model.md](./data-model.md). Contracts: [openapi.yaml](./contracts/openapi.yaml), [webhook-signature.md](./contracts/webhook-signature.md).

## Technical Context

- **Language/Version**: TypeScript 6 (strict) on Node.js 26 LTS, ESM.
- **Primary Dependencies**: NestJS 12.7, Prisma 7.10, amqplib (feature 004 consumer base), `node:crypto`, `node:https`/`node:http`, `node:net` `BlockList`, `@nestjs/schedule`. No new packages.
- **Storage**: PostgreSQL 19, new tables `webhook_endpoints`, `webhook_deliveries`.
- **Messaging**: new consumer `webhooks.dispatch` (+ `.retry`, `.dlq`) on `payments.events`.
- **Testing**: Vitest unit and e2e; a local HTTP receiver; isolated stack per webhook e2e file.
- **Performance Goals**: 95% of webhooks received within 5 s of the change with a healthy endpoint (SC-001).
- **Constraints**: no blocked address ever called (SC-007); one slow endpoint never starves others (FR-007); attempts survive restarts; secrets never in plain text at rest or in logs.
- **Scale/Scope**: new module `src/modules/webhooks/` (domain, application, infrastructure, http); 9 endpoints; 2 tables; ~8 test files.

## Constitution Check

| Principle | Status | How |
|---|---|---|
| I. Simulated money, real engineering | Pass | Real HTTP delivery, signatures, retries, SSRF protection |
| II. Clean module boundaries | Pass | Webhooks learn about payments only from events; domain rules (URL policy, backoff, signature, delivery state) are plain functions without framework imports |
| III. Correct money and state | Pass | The event body is sent unchanged; delivery states change only through guarded updates |
| IV. Idempotency and reliable events | Pass | Dispatcher uses the inbox; unique `(endpoint, event)`; write routes take `Idempotency-Key`; secrets withheld from replays |
| V. Consistent, internationalized API | Pass | `/v1`, cursor pagination, Problem Details with 3 new codes in `en` and `pt-BR`; webhook bodies untranslated |
| VI. Secure and isolated by default | Pass | Encrypted secrets, timing-safe verification documented, SSRF blocklist at delivery time, insecure URLs refused in production, every query filtered by merchant |
| VII. Observable and operable | Pass | One log line per attempt with delivery, event, endpoint, attempt, result, duration and correlation id; settings validated at startup |
| VIII. Tested against real infrastructure | Pass | e2e with real PostgreSQL, RabbitMQ and an HTTP receiver |
| Workflow and quality gates | Pass | Spec → plan → tasks → blind reviews → PR → squash |

## Project Structure

```text
prisma/schema.prisma                                   # WebhookEndpoint, WebhookDelivery
prisma/migrations/<ts>_webhooks/migration.sql          # + CHECKs and partial indexes by hand
src/config/env.schema.ts                               # WEBHOOK_* settings
src/infrastructure/messaging/topology.ts               # + webhooks.dispatch
src/infrastructure/messaging/event-consumer.ts         # handle(event, tx, meta) with the correlation id
src/modules/webhooks/
├── domain/
│   ├── webhook-endpoint.ts       # types, event types, limits
│   ├── url-policy.ts             # FR-002 checks, blocked ranges
│   ├── signature.ts              # sign(secret, t, body), header format
│   ├── backoff.ts                # delay with jitter, dead after max
│   └── ports.ts                  # repository ports
├── application/
│   ├── manage-endpoints.ts       # create, list, get, update, delete, rotate
│   └── manage-deliveries.ts      # list, get, retry
├── infrastructure/
│   ├── secret-box.ts             # AES-256-GCM encrypt/decrypt
│   ├── prisma-webhook-endpoint.repository.ts
│   ├── prisma-webhook-delivery.repository.ts   # list, claim, record, retry, purge
│   ├── webhook-dispatcher.consumer.ts          # events → deliveries
│   ├── webhook-sender.ts                       # http request with safe lookup, time limit
│   ├── webhook-worker.ts                       # rounds
│   └── webhook-purge.job.ts
├── http/ (controllers, schemas, views)
└── webhooks.module.ts
src/i18n/{en,pt-BR}/errors.json                        # 3 codes
test/support/webhook-receiver.ts, test/support/receiver-cli.mjs
test/webhook-endpoints.e2e-spec.ts, test/webhook-delivery.e2e-spec.ts, test/webhook-retries.e2e-spec.ts
```

## Complexity Tracking

None.
