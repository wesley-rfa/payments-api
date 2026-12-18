
# payments-api Constitution

## Core Principles

### I. Simulated Money, Real Engineering

- The system MUST NOT move real money, store real card data, or use real keys or credentials
  of any payment provider. Payment providers are simulated adapters.
- Everything else MUST be built to production standards: the project exists to demonstrate
  senior backend engineering to international reviewers.
- Rationale: portfolio value comes from correctness and clarity, never from real integrations.

### II. Clean Module Boundaries

- Code is organized by business module (merchants, payments, webhooks, ...), and each module
  separates `domain`, `application`, `infrastructure` and `http` layers.
- The domain layer MUST NOT import NestJS, Prisma, Redis, RabbitMQ or HTTP concerns.
- Modules talk to each other through application services or domain events, never by reaching
  into another module's persistence.
- Rationale: business rules stay testable in isolation and the architecture is easy to explain.

### III. Correct Money and State

- Amounts MUST be stored and transported as integer minor units together with an ISO 4217
  currency code. Floating point MUST NOT be used for money.
- Payment state changes MUST go through the domain model's transition rules; invalid transitions
  are rejected with a stable error code.
- Concurrent changes to the same aggregate MUST be serialized with database-level locking
  (row locks or optimistic versioning) and covered by concurrency tests.
- Rationale: double charges, lost updates and rounding errors are the classic payment bugs.

### IV. Idempotency and Reliable Events (NON-NEGOTIABLE)

- Every write endpoint MUST accept an idempotency key and return the original result on retries,
  including when identical requests arrive concurrently.
- Domain events MUST be written to a transactional outbox in the same database transaction as the
  state change, then relayed to the message broker.
- Consumers MUST be idempotent: delivery is at-least-once and duplicates are expected.
- Idempotency, outbox and webhook delivery are implemented by hand (not hidden behind a library)
  so their mechanics are visible and testable.
- Rationale: these are the guarantees a payment API is judged on.

### V. Consistent, Internationalized API

- All endpoints live under a version prefix (`/v1`). List endpoints use cursor pagination.
- Every error response follows RFC 9457 Problem Details and carries a stable, machine-readable
  English `code`. Clients integrate on `code`, never on message text.
- Human-readable messages (errors and validation) are internationalized: English by default,
  Brazilian Portuguese supported, chosen by `Accept-Language`. Codes and webhook payloads are
  never translated.
- The OpenAPI document is generated from code and MUST be in sync with the implementation.
- Rationale: predictable contracts are what integrators rely on.

### VI. Secure and Isolated by Default

- A merchant MUST never read or change another merchant's data; every feature that exposes merchant
  data includes an end-to-end test proving isolation.
- API keys and webhook secrets are compared in constant time; only hashes of API keys are stored.
- Security headers (helmet) and per-API-key rate limiting are enabled.
- Configuration is validated at startup; the app refuses to start with invalid configuration.
- Secrets MUST NOT be committed; `.env.example` documents every variable.
- Rationale: tenant isolation and secret handling are table stakes for payment systems.

### VII. Observable and Operable

- Logs are structured JSON with a correlation id propagated across HTTP, the broker and webhooks.
- Traces use OpenTelemetry; metrics are exposed in Prometheus format.
- The service exposes separate liveness and readiness checks and shuts down gracefully.
- Rationale: a reviewer must be able to see how the system behaves, not just read the code.

### VIII. Tested Against Real Infrastructure

- Every feature ships with unit tests and end-to-end tests. E2E tests run against real
  PostgreSQL, Redis and RabbitMQ (Testcontainers), not mocks.
- Failure paths (provider declines, timeouts, retries, duplicates, concurrent requests) are tested,
  not only the happy path.
- CI enforces a coverage threshold.
- Rationale: the guarantees in principles III and IV are only credible if tests prove them.

## Technology Constraints

- Runtime and framework: Node.js 26 LTS, NestJS 12 (ESM), TypeScript strict.
- Persistence: PostgreSQL 19 with Prisma 7 (versioned migrations).
- Cache and rate limiting: Redis 8. Messaging: RabbitMQ 4.
- Tests: Vitest, Supertest, Testcontainers. Lint and format: oxlint, Prettier.
- Local stack: `docker compose up` brings up the API and all dependencies with one command
  (api 3100, postgres 5434, redis 6381, rabbitmq 5673/15673).
- Documentation: README in English with Mermaid diagrams; technical decisions in
  `docs/decisions.md` (context, decision, alternatives, consequence); product questions in
  `docs/open-questions.md`. Business rules are never invented to fill a gap.

## Development Workflow and Quality Gates

- No code without an approved spec, plan and tasks (`specs/NNN-name/`), produced with Spec Kit.
- Spec, plan and tasks receive an independent (blind) review before implementation.
- One branch per feature, named after its spec folder. `main` is never committed to directly.
- Conventional Commits in English, one commit per task. Git hooks enforce lint, type checks,
  unit tests and the commit message convention.
- Before each commit: lint, type checks, unit and e2e tests pass.
- Every change reaches `main` through a pull request that uses the repository template and receives
  an independent (blind) review; pull requests are squash-merged.
- CI runs lint, type checks, unit and e2e tests, coverage and security scanning on every pull request.

## Governance

- This constitution supersedes other practices in the repository. Specs, plans and reviews MUST
  check compliance with it; deviations are justified in the plan's complexity tracking and recorded
  in `docs/decisions.md`.
- Amendments are made through a pull request that updates this file, explains the change and bumps
  the version: MAJOR for removed or redefined principles, MINOR for new principles or materially
  expanded guidance, PATCH for clarifications.
- Runtime guidance for agents lives in `CLAUDE.md` and `AGENTS.md`.

**Version**: 1.0.0 | **Ratified**: 2026-12-18 | **Last Amended**: 2026-12-18
