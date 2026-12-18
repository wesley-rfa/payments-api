# Data Model: Refunds

## refunds (new)

| Column | Type | Rules |
|---|---|---|
| id | uuid | PK, UUID v7 (`uuidv7()`); also the provider identity (`<id>:refund`) |
| payment_id | uuid | FK payments, not null |
| merchant_id | uuid | FK merchants, not null (copied from the payment, for tenant filters) |
| amount | bigint | not null, `amount > 0` (CHECK), ≤ the payment's amount (enforced by the reservation, R2) |
| currency | char(3) | not null, the payment's currency (CHECK BRL, USD, EUR) |
| status | text | `pending`, `succeeded`, `failed` (CHECK) |
| reason | text | null or `duplicate`, `fraudulent`, `requested_by_customer` (CHECK) |
| requested_amount | bigint | null; the amount as requested (null = everything left), for the idempotency guard (R7) |
| failure_code | text | null or `refund_declined`, `provider_unavailable`; CHECK `(status = 'failed') = (failure_code IS NOT NULL AND failed_at IS NOT NULL)` |
| provider_reference | varchar(64) | null; set when succeeded |
| idempotency_key | varchar(255) | not null; unique with merchant_id |
| attempts | int | not null, default 0, CHECK `>= 0` |
| next_attempt_at | timestamptz | not null, default now() |
| locked_until | timestamptz | null |
| lease_token | uuid | null; CHECK `(locked_until IS NULL) = (lease_token IS NULL)` |
| last_error | varchar(500) | null; last unknown outcome (`unavailable`, `timeout`) |
| created_at, updated_at | timestamptz | not null |
| succeeded_at | timestamptz | null; CHECK `(status = 'succeeded') = (succeeded_at IS NOT NULL)` |
| failed_at | timestamptz | null |

Indexes: `(payment_id, id DESC)` for listing a payment's refunds; `(merchant_id, id)` for reads; partial `(next_attempt_at) WHERE status = 'pending'` for the worker; partial `(payment_id) WHERE status = 'pending'` for the refundable sum.

State transitions: `pending → succeeded`, `pending → failed`. Rows are never deleted.

## payments (changed)

| Column | Change |
|---|---|
| status | enum `payment_status` gains `refunded` |
| refunded_amount | new bigint, not null, default 0; CHECK `0 <= refunded_amount AND refunded_amount <= amount` |
| refunded_at | new timestamptz, null |

CHECKs: `(status = 'refunded') = (refunded_amount = amount)`; `(status = 'refunded') = (refunded_at IS NOT NULL)`; `refunded_amount = 0 OR status IN ('captured', 'refunded')`. `payments_authorized_fields_check` and `payments_captured_fields_check` are dropped and added again with `refunded` in their lists.

**Two migrations:** PostgreSQL cannot use a new enum value in the transaction that adds it (error 55P04), as feature 003 found: the first adds enum values, columns and the table; the second adds every CHECK that mentions `'refunded'`.

Domain: `Payment.refundedAmount`, `Payment.refundedAt`; `PaymentStatus` gains `refunded`; the state machine action `refund` is allowed only from `captured`.

## payment_events (changed)

| Column | Change |
|---|---|
| type | enum `payment_event_type` gains `refunded` |
| refund_id | new uuid, null; FK refunds; set exactly for `refunded` entries (CHECK) |
| amount | new bigint, null; the refund amount, set exactly for `refunded` entries (CHECK `amount > 0`) |

A `refunded` entry has `from_status = 'captured'` and `to_status` `captured` or `refunded`.

## payment_summary_entries (changed)

| Column | Change |
|---|---|
| refunded_amount | new bigint, not null, default 0, CHECK `>= 0` |
| status | the summary's status list gains `refunded` |

## fake_provider_operations (changed)

| Column | Change |
|---|---|
| operation | CHECK gains `refund`; key `<refundId>:refund` |
| outcome | `declined` allowed for `authorize` and `refund` |
| decline_code | gains `refund_declined` |

## webhook_endpoints (changed)

The `webhook_event_types_valid` function accepts `payment.refunded`, `refund.created`, `refund.succeeded`, `refund.failed`, and an explicit list of 1 to 9 types.

## Configuration (new)

| Setting | Default | Rule |
|---|---|---|
| REFUND_WORKER_ENABLED | `true` | boolean |
| REFUND_RETRY_POLL_MS | 1000 | 50..60000 |
| REFUND_RETRY_BATCH | 10 | 1..100 |
| REFUND_MAX_ATTEMPTS | 8 | 2..20 |
| REFUND_RETRY_BASE_MS | 60000 | 10..3600000, ≤ REFUND_RETRY_MAX_MS |
| REFUND_RETRY_MAX_MS | 3600000 | 10..86400000 |
