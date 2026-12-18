# Technical decisions

One entry per relevant decision: context, decision, alternatives, consequence. Newest at the bottom.

---

## 001 — Spec Kit as the development workflow

- **Context:** The project is built in long unattended sessions and must be explainable in interviews.
- **Decision:** Use GitHub Spec Kit with the Claude integration. Commands are skills: `/speckit-constitution`, `/speckit-specify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement` (plus clarify/analyze).
- **Alternatives:** Free-form development; ad-hoc ADRs only.
- **Consequence:** Every feature lives in `specs/NNN-name/` with spec, plan and tasks. No code without a spec.

## 002 — NestJS 12 official scaffold (ESM, Vitest, oxlint)

- **Context:** We want the latest NestJS. The NestJS 12 CLI generates an ESM project with Vitest and oxlint, not Jest and ESLint.
- **Decision:** Keep the defaults of the official scaffold (`@nestjs/cli` 12.0.15, `@nestjs/core` 12.7.2, TypeScript 6, Vitest 4, oxlint). Initial instructions mentioned Jest; Vitest replaces it.
- **Alternatives:** Force Jest + ESLint (extra config work, goes against the framework default).
- **Consequence:** Imports use `.js` extensions (ESM). Tests run with `npm test` / `npm run test:e2e`.
- **Exception noted:** The scaffold was created before the `000-project-foundation` spec, at the owner's explicit request. Everything else in the foundation goes through the spec.

## 003 — Removed `@nestjs/observe` and `@nestjs/mau`

- **Context:** The NestJS 12 scaffold wires up `@nestjs/observe` (hosted observability SaaS) and `@nestjs/mau` (hosted deploy), both needing an account and keys.
- **Decision:** Remove both. Observability will use vendor-neutral OpenTelemetry + Prometheus (feature 007).
- **Alternatives:** Keep Observe with a free account.
- **Consequence:** No external account needed to run the project; a reviewer can run everything locally. The `deploy` script was removed.

## 004 — Node 26 LTS

- **Context:** Node 22 was installed locally; its bundled npm (11.5.2) crashed while installing the NestJS 12 dependency tree (`Cannot read properties of null (reading 'edgesOut')`).
- **Decision:** Use Node 26 LTS (current Active LTS), pinned in `.nvmrc` and `engines` (`>=26`).
- **Alternatives:** Node 24 (maintenance LTS); stay on 22 and upgrade npm.
- **Consequence:** Run `nvm use` before working. CI must use Node 26.

## 005 — Latest stable infrastructure versions

- **Context:** Owner asked for the latest versions.
- **Decision:** PostgreSQL 19, Redis 8.12, RabbitMQ 4.4. ORM stays open for the plan, but Prisma 8 is excluded because its npm `latest` tag currently points to a release candidate (`8.0.0-rc.45`); if Prisma is chosen, use 7.10.x.
- **Alternatives:** PostgreSQL 16 (original plan).
- **Consequence:** Docker images pinned to major/minor tags in `docker-compose.yml` (feature 000).

## 006 — API port 3100

- **Context:** Another project runs in parallel on port 3000.
- **Decision:** Default `PORT` is 3100 in `src/main.ts`.
- **Consequence:** Matches the fixed ports in `CLAUDE.md`.

## 007 — Direction for git hooks, i18n and error format (detailed in 000 plan)

- **Context:** Owner asked for a pre-commit hook and i18n.
- **Decision:**
  - Hooks with husky + lint-staged + commitlint. `pre-commit`: lint-staged, typecheck, unit tests. `commit-msg`: Conventional Commits. E2E tests stay out of the hook (need Docker, slow) and run in CI and before each agent commit.
  - i18n with `@nestjs/i18n` (first-party, see 009), `en` default + `pt-BR`, via `Accept-Language`.
  - Errors follow RFC 9457 Problem Details with a stable English `code`; only the human-readable fields (`title`, `detail`, field messages) are translated.
- **Alternatives:** simple-git-hooks / lefthook; translating error codes (bad: breaks client integrations).
- **Consequence:** Clients integrate on `code`, never on translated text.

## 008 — Prisma 7 as the ORM

- **Context:** The plan left Prisma vs TypeORM open. Owner chose Prisma.
- **Decision:** Prisma 7.10 (stable) with the `prisma-client` generator (ESM output), the `@prisma/adapter-pg` driver adapter and `prisma migrate` for migrations. Wrapped in a `PrismaService` provider (NestJS has no first-party Prisma module).
- **Alternatives:** TypeORM 1.x (has the first-party `@nestjs/typeorm`); Drizzle (`@nestjs/drizzle`); Prisma 8 (still a release candidate).
- **Consequence:**
  - Typed queries generated from `schema.prisma`; migrations are versioned SQL files.
  - Row locks (`SELECT ... FOR UPDATE`, `SKIP LOCKED`) are not in the Prisma query API: they are written with `$queryRaw` inside `$transaction`. This is expected and is a good interview talking point.
  - The installed `nestjs-data` agent skill covers TypeORM/Drizzle only, so Prisma patterns come from Prisma docs.

## 009 — First-party NestJS packages vs hand-written patterns

- **Context:** NestJS 12 ships first-party `@nestjs/i18n`, `@nestjs/idempotency`, `@nestjs/outbox` and `@nestjs/webhooks` (all 1.0.0). The core of this portfolio is showing that I understand idempotency, outbox and webhook delivery.
- **Decision:**
  - i18n: use first-party `@nestjs/i18n` (not the core of the project; replaces the community `nestjs-i18n`).
  - Idempotency, outbox and webhooks: **implement by hand** on Prisma, Redis and RabbitMQ, so the mechanics are visible and testable. The README mentions the first-party packages as what to evaluate in a real production system.
- **Alternatives:** Use the first-party packages for everything (less code, but hides exactly what interviewers ask about).
- **Consequence:** More code to write and test in features 002, 004 and 005; each must be explainable without AI.
