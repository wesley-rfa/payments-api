# Research: Payment State Machine and Fake Provider

Each entry: decision, rationale, alternatives considered.

## R1. Where the transition rules live

- **Decision:** A pure domain module `payment-state-machine.ts` with a table `action → allowed from-states → to-state(s)` and one function `transition(payment, action, outcome)` that returns the new payment fields and the history entry, or throws `PAYMENT_INVALID_TRANSITION` with `{ currentStatus, action }`. Use cases call it; repositories never set `status` on their own.
- **Rationale:** Constitution III asks for one place with the rules. A table can be tested exhaustively (5 states × 3 actions) and read in an interview in seconds.
- **Alternatives:** A class per state (State pattern), which is more code for five states; a library such as XState, which hides the rules from the reader.

## R2. Serializing concurrent changes: row lock held across the provider call

- **Decision:** Each transition runs in one interactive transaction:
  1. `set_config('lock_timeout', …)`;
  2. `SELECT … FROM payments WHERE id = $1 AND merchant_id = $2 FOR UPDATE`;
  3. check the transition on the locked row;
  4. call the provider (when the action needs it), bounded by its time limit and retries;
  5. update the payment and insert the history entry;
  6. commit.

  Concurrent requests on the same payment wait on the row lock and then see the new state, so they get `409 PAYMENT_INVALID_TRANSITION` (spec US4).
- **Rationale:** The lock guarantees one transition per state with the simplest possible reasoning: "only one request at a time touches this payment". Holding it across the provider call is acceptable because the call is bounded (time limit × attempts, R5), and the provider is idempotent per payment action (R4), so a crash after the provider call cannot cause a second effect.
- **Cost, accepted and documented:** a waiting request holds a pooled database connection while it waits. A burst on one payment can therefore use up to N pool connections for up to one provider call. Waits are bounded:
  - the pool checkout by `connectionTimeoutMillis` (2 s), which fires before Prisma's `maxWait`;
  - the row lock by `lock_timeout` (3 s for transitions).

  Both answer `503 SERVICE_UNAVAILABLE` with `Retry-After: 1`. The pool-checkout error (`timeout exceeded when trying to connect`) is added to `isBusyError`, so it is never a `500`. The pool size becomes explicit config (`DATABASE_POOL_MAX`, default 10).
- **The provider never shares the payments pool:** the fake provider has its own connection pool (R4). If it used the payments pool, a transition holding one connection would wait for a second one; with about 10 concurrent transitions every connection would be held by a transaction waiting for another, and the pool would deadlock. An external provider never shares our pool anyway.
- **Alternatives:**
  - Optimistic versioning (`UPDATE … WHERE version = v`): no waiting, but two concurrent requests would both call the provider, and a capture racing a cancel would ask the provider to capture *and* void the same authorization. Correctness would then rest on the provider's own state checks.
  - Lock, mark "in flight", commit, call the provider, lock again and apply: no connection held during the call, but it needs an extra state and recovery for leases left by crashes. Worth it with a slow real provider; out of proportion here.
  - `FOR UPDATE NOWAIT`: losers would get a "busy" error instead of the real new state.

## R3. History in the same transaction

- **Decision:** Table `payment_events`, one row per creation and per transition, inserted in the same transaction as the state change (payment creation now inserts its `created` event in the same transaction as the payment). Ids are UUIDv7 so they sort by time; the history is read with keyset pagination oldest first (`id > cursor`).
- **Rationale:** If the state and its history were written separately, a crash could leave a transition without an entry and SC-004 (replaying the history reproduces the state) would fail.
- **Backfill:** the migration inserts a `created` event for every existing payment, with `occurred_at = created_at` (FR-016). All existing payments are `pending`, so no other entries are needed.
- **Relation to feature 004:** this is a domain audit trail read through the API, not the outbox. Feature 004 adds the outbox table, written in the same transaction too.

## R4. The simulated provider and its memory

- **Decision:** A separate module `src/modules/fake-provider/` that plays an external provider. It has its own table `fake_provider_operations` with `UNIQUE (idempotency_key)`. The payments module reaches it only through a port (`PaymentProvider`) implemented by an adapter.
  - The adapter sends an idempotency key per payment action: `<paymentId>:authorize`, `<paymentId>:capture`, `<paymentId>:void`.
  - The provider processes a key once: the first call decides and records the outcome (insert with `ON CONFLICT DO NOTHING`, then read back). Every later call with that key returns the recorded outcome, whatever its parameters. A later confirm with another payment method therefore gets the first attempt's outcome. This is documented, since that is how idempotency keys behave at real providers.
  - **Own connection pool:** the fake provider uses its own Prisma client and pool (`max` 5) on the same database, and only touches its own table (R2, pool deadlock).
  - **Payment method:** an authorize answer includes the payment method recorded with it. The payment stores that value, not the request's, so a retry with another token cannot make the payment contradict its result.
  - **Void without an authorization** (cancel of a `pending` payment that never reached the provider) is a success with no effect. The provider records it, so a later authorize for that payment is refused.
  - **Refusals:** capture or void without a successful authorization, capture after void, void after capture, and authorize after void are refused with a distinct `ProviderRejectedError`. Refusals are not recorded and are not "declines" (`declined` exists only for authorize). The lock of R2 makes them impossible while every call gets its answer. After a timeout they can happen (a capture that timed out, then a cancel): the refusal says what the provider already did, and the payment follows it and answers `409` (decision 045, added after the PR review). Any other refusal is an internal error (`500`, logged with the payment id): the two systems drifted apart.
- **Behavior by test token** (confirm):

  | Token | Provider behavior | Payment result |
  |---|---|---|
  | `pm_test_success` | authorizes | `authorized` |
  | `pm_test_declined` | declines with `card_declined` | `failed` |
  | `pm_test_insufficient_funds` | declines with `insufficient_funds` | `failed` |
  | `pm_test_provider_unavailable` | answers "unavailable" on every call; records nothing | stays `pending`, `503` |
  | `pm_test_flaky` | first call unavailable, then authorizes | `authorized` (via automatic retry) |
  | `pm_test_timeout` | authorizes and records at once, but the first answer for this key arrives after the time limit; later calls answer at once | first confirm `503` and `pending`; next confirm `authorized` |

  Capture and void succeed when the authorization succeeded. A test-only switch (`failNextCalls(operation, n, mode)`) makes the next calls fail as `unavailable` (records nothing) or `timeout` (records, then answers late), for spec US2 scenario 6 and US3 scenario 5.
- **Rationale:** The token makes every path reproducible from the API (quickstart, Bruno, e2e) without mocks. Storing operations in PostgreSQL means the provider "remembers" across restarts, as a real one does, and lets tests count provider effects (SC-001, SC-002).
- **Alternatives:** Magic amounts (for example `amount = 4000` declines), which couples test outcomes to money values; in-memory memory, which is lost on restart and invisible to tests; a separate container, which is more infrastructure for no gain in what the project shows.

## R5. Time limit and retries

- **Decision:** The adapter wraps each provider call in a time limit (`PROVIDER_TIMEOUT_MS`, default 2000 ms) and retries only "unavailable" answers, up to `PROVIDER_MAX_RETRIES` times (default 2), with exponential backoff (100 ms, 200 ms…). A timeout is **not** retried in the same request:
  - its outcome is unknown and may still be in progress;
  - a retry would lengthen the time the payment row is locked;
  - the merchant's next confirmation gets the recorded outcome (R4).

  Both cases leave the payment unchanged and answer `503 PROVIDER_UNAVAILABLE` with `Retry-After: 1`.
- **Time budget inside the transaction:** a transition's transaction runs with `lock_timeout` 3 s and a transaction timeout of 15 s. The worst case inside it is the lock wait plus every provider attempt at the full time limit plus the backoff. At startup the config is rejected unless:
  - `3000 + PROVIDER_TIMEOUT_MS × (PROVIDER_MAX_RETRIES + 1) + 100 × (2^PROVIDER_MAX_RETRIES − 1) < 15000`;
  - `FAKE_PROVIDER_LATENCY_MS < PROVIDER_TIMEOUT_MS`, or every call would time out.

  This holds with the defaults: 3000 + 6000 + 300 = 9300.
- **Rationale:** "Retry transient errors, not unknown outcomes, within a request; rely on idempotency across requests" is the standard rule and easy to defend. The worst-case time inside the lock is the time limit plus the backoff, about 2.3 s with the defaults.
- **Alternatives:** `@nestjs/resilience`, which would work but hides the rule this feature wants to show; retrying timeouts too, which makes the lock time unpredictable.
- **Config:** `PROVIDER_TIMEOUT_MS` (100–30000), `PROVIDER_MAX_RETRIES` (0–5), `FAKE_PROVIDER_LATENCY_MS` (0–5000, default 50) is the simulated processing time of every provider call, and `DATABASE_POOL_MAX` (2–100, default 10).

## R6. Retry-After on Problem Details

- **Decision:** `AppException` gains an optional `retryAfterSeconds`. The Problem Details filter sets the `Retry-After` header when present. `PROVIDER_UNAVAILABLE` and the busy `SERVICE_UNAVAILABLE` (lock or pool wait, features 001 and 003) use 1 second.
- **Alternatives:** Setting the header in each controller, which repeats itself and is easy to forget.

## R7. Idempotency on transitions

- **Decision:** Confirm, capture and cancel use `@Idempotent()` (optional key). Their `503` and `409` answers release the key (feature 002 rule for `HttpException`), so a retry with the same key runs again. That is what the merchant wants after a provider outage.
- **Rationale:** The state machine already prevents a double effect; the key adds "same answer on retry".

## R8. Failure codes and payment method storage

- **Decision:** `failure_code` is `VARCHAR(40)` with a `CHECK` on the known values (`card_declined`, `insufficient_funds`). `payment_method` (`VARCHAR(40)`) stores the token of the confirmation that reached the provider, and `provider_reference` (`VARCHAR(64)`) stores the provider's id for the authorization. All are null until set.
- **Rationale:** `CHECK` constraints are easier to extend than a Postgres enum (`ALTER TYPE … ADD VALUE` cannot run with other statements that use the value in one transaction).
- **Status enum:** `payment_status` gains `authorized`, `captured`, `failed`, `canceled` with `ALTER TYPE … ADD VALUE`. Prisma runs a migration script in one transaction, and Postgres cannot use an enum value added in the same transaction. So the first migration only adds values, columns and tables. A second migration (`payment_state_checks`) adds the consistency `CHECK`s that mention the new values:
  - `failed` ⇔ `failure_code` and `failed_at` set;
  - `authorized` and `captured` ⇒ `authorized_at` and `provider_reference` set;
  - `captured` ⇒ `captured_at` set;
  - `canceled` ⇒ `canceled_at` set.

  The database then rejects an impossible combination even if a bug lets one through (constitution III).

## R9. Testing the backfill

- **Decision:** The migration test creates a second database in the test container. It applies the migrations up to feature 002 (a temporary copy of `prisma/` without the newer folders), inserts a merchant and two payments, then applies the remaining migrations, and asserts one `created` event per payment with `occurred_at = created_at`.
- **Rationale:** The shared test database is migrated once before any test runs, so it can never hold rows from before the migration.
