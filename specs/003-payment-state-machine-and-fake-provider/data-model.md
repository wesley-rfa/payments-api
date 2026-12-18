# Data Model: Payment State Machine and Fake Provider

## Payment (`payments`): changed

New and changed fields (the others are unchanged from feature 002):

| Field | Type | Rules |
|---|---|---|
| `status` | enum `payment_status` | `pending`, `authorized`, `captured`, `failed`, `canceled` (enum gains four values) |
| `paymentMethod` | VARCHAR(40) | Nullable; the payment method the provider recorded for the authorization attempt (reported by the provider, not copied from the request) |
| `providerReference` | VARCHAR(64) | Nullable; the provider's id for the authorization, set with `authorized` |
| `failureCode` | VARCHAR(40) | Nullable; `CHECK (failure_code IN ('card_declined','insufficient_funds'))`; set only with `failed` |
| `authorizedAt` | TIMESTAMPTZ(3) | Nullable; set by `pending → authorized` |
| `capturedAt` | TIMESTAMPTZ(3) | Nullable; set by `authorized → captured` |
| `failedAt` | TIMESTAMPTZ(3) | Nullable; set by `pending → failed` |
| `canceledAt` | TIMESTAMPTZ(3) | Nullable; set by `pending → canceled` or `authorized → canceled` |

State machine (the only allowed changes, research R1):

```text
                confirm (authorized)          capture
   pending ───────────────────────► authorized ─────────► captured
     │  │                                │
     │  └── confirm (declined) ──► failed│
     │                                   │ cancel
     └────────── cancel ──────────► canceled ◄┘
```

| Action | Allowed from | To | Provider call |
|---|---|---|---|
| `confirm` | `pending` | `authorized` or `failed` | authorize |
| `capture` | `authorized` | `captured` | capture |
| `cancel` | `pending` | `canceled` | void (a success with no effect when nothing was authorized) |
| `cancel` | `authorized` | `canceled` | void |

Anything else → `409 PAYMENT_INVALID_TRANSITION` with `currentStatus` and `action`.

Consistency `CHECK`s (second migration, research R8): `status = 'failed'` ⇔ `failure_code` and `failed_at` are not null; `status IN ('authorized','captured')` ⇒ `authorized_at` and `provider_reference` are not null; `status = 'captured'` ⇒ `captured_at` is not null; `status = 'canceled'` ⇒ `canceled_at` is not null.

## Payment event (`payment_events`): new

| Field | Type | Rules |
|---|---|---|
| `id` | UUID v7 | Primary key; time-ordered, used as the history cursor |
| `paymentId` | UUID | FK `payments.id`, `ON DELETE RESTRICT` |
| `merchantId` | UUID | FK `merchants.id`, `ON DELETE RESTRICT`; copied from the payment so tenant filters need no join |
| `type` | enum `payment_event_type` | `created`, `authorized`, `failed`, `captured`, `canceled` |
| `fromStatus` | enum `payment_status` | Nullable (null for `created`) |
| `toStatus` | enum `payment_status` | Required |
| `failureCode` | VARCHAR(40) | Nullable; only for `failed` |
| `occurredAt` | TIMESTAMPTZ(3) | Default `now()`; equals the payment's matching `…At` field |

Index: `(payment_id, id)` for the history read. Rows are only inserted, never updated or deleted.

Backfill (migration): one `created` event (`fromStatus` null, `toStatus` `pending`, `occurredAt = payments.created_at`) for each existing payment.

## Provider operation (`fake_provider_operations`): new, owned by the fake provider

| Field | Type | Rules |
|---|---|---|
| `id` | UUID v7 | Primary key; also the provider reference returned for an authorization |
| `idempotencyKey` | VARCHAR(128) | `UNIQUE`; `<paymentId>:authorize`, `:capture` or `:void` |
| `operation` | VARCHAR(16) | `authorize`, `capture`, `void` (`CHECK`) |
| `paymentReference` | UUID | The merchant-side payment id (no FK: the provider is "external") |
| `amount` | BIGINT | Minor units |
| `currency` | CHAR(3) | |
| `paymentMethod` | VARCHAR(40) | Nullable; authorize only |
| `outcome` | VARCHAR(16) | `succeeded` or `declined` (`CHECK`); `declined` only for `authorize` (`CHECK`) |
| `declineCode` | VARCHAR(40) | Nullable; `card_declined` or `insufficient_funds` |
| `createdAt` | TIMESTAMPTZ(3) | Default `now()` |

The provider never writes "unavailable" outcomes: an unavailable call records nothing, so a later call is processed for the first time. Refusals (capture/void without a successful authorization, capture after void, void after capture, authorize after void) are not recorded either. A `void` with no successful authorization is recorded as `succeeded` with no effect.

The fake provider reaches this table through its own connection pool (`max` 5), never through the payments pool (research R2).

## Test payment method tokens

| Token | Confirm result |
|---|---|
| `pm_test_success` | `authorized` |
| `pm_test_declined` | `failed`, `card_declined` |
| `pm_test_insufficient_funds` | `failed`, `insufficient_funds` |
| `pm_test_provider_unavailable` | `503`, stays `pending` |
| `pm_test_flaky` | `authorized` after one automatic retry |
| `pm_test_timeout` | first confirm `503` and `pending`; next confirm `authorized`; a cancel instead voids the recorded authorization |

## Configuration (new)

| Variable | Default | Range |
|---|---|---|
| `PROVIDER_TIMEOUT_MS` | 2000 | 100–30000 |
| `PROVIDER_MAX_RETRIES` | 2 | 0–5 |
| `FAKE_PROVIDER_LATENCY_MS` | 50 | 0–5000, below `PROVIDER_TIMEOUT_MS` |
| `DATABASE_POOL_MAX` | 10 | 2–100 |

Startup check (research R5): `3000 + PROVIDER_TIMEOUT_MS × (PROVIDER_MAX_RETRIES + 1) + 100 × (2^PROVIDER_MAX_RETRIES − 1) < 15000`.

Transition transaction options: pool wait 2 s (`connectionTimeoutMillis`, which fires before `maxWait`), `lock_timeout` 3 s, transaction timeout 15 s.
