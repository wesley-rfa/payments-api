# Data Model: Merchants and API Keys

## Merchant (`merchants`)

| Field | Type | Rules |
|---|---|---|
| `id` | UUID v7 | Primary key, generated |
| `name` | text | Required, trimmed, 2–100 characters |
| `email` | text | Required, trimmed and lower-cased before storing, valid email, max 254 characters, unique |
| `createdAt` | timestamptz(3) | Set on insert |
| `updatedAt` | timestamptz(3) | Set on insert and update |

Relations: one merchant has many API keys (`onDelete: Restrict`; merchants are never deleted in this feature).

## ApiKey (`api_keys`)

| Field | Type | Rules |
|---|---|---|
| `id` | UUID v7 | Primary key, generated; public identifier of the key |
| `merchantId` | UUID | Foreign key to `merchants.id`, required |
| `prefix` | char(12) | Lower-case hex, unique; used to find the key |
| `hash` | bytea (32 bytes) | SHA-256 of the full key value; never returned |
| `hint` | text | `sk_test_<prefix>…<last 4 characters>`; safe to show |
| `createdAt` | timestamptz(3) | Set on insert |
| `lastUsedAt` | timestamptz(3), nullable | Updated at most once per 60 s |
| `revokedAt` | timestamptz(3), nullable | Set once; a key is **active** while it is null |

Indexes: unique `prefix`; `(merchantId, id)` for listing and scoped lookups.

Invariant: every merchant has at least one active key after any committed change made through the API
(enforced in the application layer under a merchant row lock).

State: `active → revoked` (terminal). Rotation = revoke + create, in one transaction.

## ApiKeySecret (value, never stored)

| Part | Format |
|---|---|
| Full value | `sk_test_<prefix>_<secret>` matching `^sk_test_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$` |
| `prefix` | 6 random bytes, hex |
| `secret` | 32 random bytes, base64url without padding |

## Principal (request scope, not stored)

| Kind | Fields |
|---|---|
| `merchant` | `merchantId`, `apiKeyId` |
| `operator` | none |

## Configuration (added)

| Name | Required | Secret | Rules | Default |
|---|---|---|---|---|
| `OPERATOR_API_KEY` | yes | yes | at least 32 characters | none |
| `RATE_LIMIT_PER_MINUTE` | no | no | integer 1–100000 | 100 |
| `AUTH_FAILURE_LIMIT_PER_MINUTE` | no | no | integer 1–10000 | 20 |

## Error codes (added)

| Code | Status | When |
|---|---|---|
| `MERCHANT_EMAIL_TAKEN` | 409 | Creating a merchant with an email already in use |
| `LAST_ACTIVE_KEY` | 409 | Revoking the merchant's only active key |
| `API_KEY_REVOKED` | 409 | Rotating a key that is already revoked |

Existing codes used: `UNAUTHORIZED` (401, now with `WWW-Authenticate: Bearer`), `RESOURCE_NOT_FOUND`
(404), `VALIDATION_FAILED` (400), `TOO_MANY_REQUESTS` (429, with `Retry-After`).

## Response shapes

- **MerchantView**: `{ id, name, email, createdAt }`
- **ApiKeyView**: `{ id, hint, createdAt, lastUsedAt, revokedAt }`
- **CreatedApiKey**: `ApiKeyView & { key }`, where `key` is the full secret value, present only in creation and rotation responses
- **Page<T>**: `{ data: T[], nextCursor: string | null }`
