# Data Model: Create Payment with Idempotency

## Payment (`payments`)

| Field | Type | Rules |
|---|---|---|
| `id` | UUID v7 | Primary key |
| `merchantId` | UUID | FK `merchants.id`, `ON DELETE RESTRICT`; required |
| `amount` | BIGINT | Integer minor units, `CHECK 1 ≤ amount ≤ 999999999999` |
| `currency` | CHAR(3) | `BRL`, `USD` or `EUR` (`CHECK`) |
| `status` | enum `payment_status` | `pending` only in this feature |
| `description` | VARCHAR(255) | Nullable; no control characters |
| `metadata` | JSONB | String-to-string object, ≤ 20 keys, key 1–40 chars, value ≤ 500 chars, no control characters; default `{}` |
| `idempotencyKey` | VARCHAR(255) | Required; `UNIQUE (merchant_id, idempotency_key)`, never expires |
| `createdAt`, `updatedAt` | TIMESTAMPTZ(3) | Set by the database / Prisma |

Indexes: `(merchant_id, id)` for listing; unique `payments_merchant_id_idempotency_key_key`.

State: `pending` (initial). Transitions arrive in feature 003.

## Idempotency record (`idempotency_keys`)

| Field | Type | Rules |
|---|---|---|
| `id` | UUID v7 | Primary key |
| `scope` | VARCHAR(64) | `merchant:<uuid>` or `operator` |
| `key` | VARCHAR(255) | 1–255 printable ASCII; `UNIQUE (scope, key)` |
| `fingerprint` | CHAR(64) | SHA-256 hex of method, path and canonical body |
| `state` | enum `idempotency_state` | `in_progress` → `completed` |
| `lockToken` | UUID | Set while `in_progress`; `NULL` once completed |
| `lockedAt` | TIMESTAMPTZ(3) | Set while `in_progress` |
| `responseStatus` | INTEGER | 2xx, set when completed |
| `responseBody` | TEXT | Stored JSON body as written (secrets withheld); `NULL` for 204 |
| `createdAt` | TIMESTAMPTZ(3) | First use |
| `expiresAt` | TIMESTAMPTZ(3) | `createdAt + 24 h`; index for the purge; reset on takeover |

Lifecycle:

```text
(absent) --claim--> in_progress --2xx--> completed --24 h--> expired --purge--> (absent)
              in_progress --known error (4xx/503)--> (absent)    (released)
              in_progress --60 s without completion--> taken over by the next claim (all columns reset)
              expired --claim--> in_progress (taken over, all columns reset)
```
