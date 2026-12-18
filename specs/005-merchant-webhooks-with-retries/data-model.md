# Data Model: Merchant Webhooks with Retries

## webhook_endpoints

| Column | Type | Rules |
|---|---|---|
| id | uuid | PK, UUID v7 |
| merchant_id | uuid | FK merchants, not null |
| url | text | not null, ≤ 2,048 characters, absolute URL (FR-002) |
| event_types | text[] | not null; `{*}` or 1–5 distinct payment event types |
| status | text | `enabled` or `disabled` (CHECK) |
| secret_ciphertext | text | not null, `v1.<iv>.<tag>.<ciphertext>` (R1); `''` after delete |
| created_at, updated_at | timestamptz | not null |
| deleted_at | timestamptz | null; set on delete |

Indexes: `(merchant_id, id DESC) WHERE deleted_at IS NULL` for listing (UUID v7 ids page newest first, decision 025).

## webhook_deliveries

| Column | Type | Rules |
|---|---|---|
| id | uuid | PK, UUID v7 |
| endpoint_id | uuid | FK webhook_endpoints, not null |
| merchant_id | uuid | not null (for isolation checks without a join) |
| event_id | uuid | not null; unique with endpoint_id |
| event_type | text | not null |
| body | text | not null, the exact JSON sent |
| correlation_id | text | null |
| status | text | `pending`, `delivered`, `dead`, `canceled` (CHECK) |
| attempts | int | ≥ 0 |
| next_attempt_at | timestamptz | not null |
| locked_until | timestamptz | null (lease) |
| lease_token | uuid | null; set on claim, required to record a result |
| last_attempt_at | timestamptz | null |
| last_status_code | int | null, 100–599 |
| last_error | text | null, ≤ 500 characters |
| delivered_at | timestamptz | null |
| created_at, updated_at | timestamptz | not null |

Indexes: unique `(endpoint_id, event_id)`; `(next_attempt_at) WHERE status = 'pending'` for claiming; `(endpoint_id, locked_until) WHERE status = 'pending'` for the in-flight count per endpoint; `(endpoint_id, id DESC)` for listing; `(updated_at) WHERE status <> 'pending'` for the purge.

## State of a delivery

```text
pending --2xx--> delivered --resend--> pending
pending --last attempt fails--> dead --resend--> pending
pending --endpoint deleted--> canceled
```

A failed attempt that is not the last keeps `pending` with a later `next_attempt_at`.
