# Data Model: Project Foundation

This feature stores no business data and creates no database tables. The entities below are the
contract-level structures the foundation introduces.

## ProblemDetails (error response body)

| Field | Type | Required | Notes |
|---|---|---|---|
| `type` | string (URI) | yes | `https://github.com/wesley-rfa/payments-api/blob/main/docs/error-codes.md#<code-lowercase>` |
| `title` | string | yes | Short, translated summary of the code |
| `status` | integer | yes | HTTP status, equal to the response status |
| `detail` | string | yes | Translated explanation for this occurrence |
| `instance` | string | yes | Request path (without query string) |
| `code` | string | yes | Stable code, `^[A-Z][A-Z0-9_]*$`, never translated |
| `requestId` | string | yes | Same value as the `X-Request-Id` response header |
| `errors` | FieldError[] | only for `VALIDATION_FAILED` | One entry per invalid field |

Rules: `Content-Type: application/problem+json`; no stack traces, SQL, file paths or secrets in any field.

## FieldError

| Field | Type | Notes |
|---|---|---|
| `path` | string | Dotted path from the request part, prefixed by the part: `body.amount`, `query.limit`, `params.id` |
| `code` | string | Lower-case issue code from the validator (`invalid_type`, `too_small`, `invalid_format`, ...); stable |
| `message` | string | Translated message |

## ErrorCode (catalog entry)

| Field | Type | Notes |
|---|---|---|
| `code` | string | Unique, upper snake case |
| `status` | integer | HTTP status the code is always returned with |
| `titleKey` / `detailKey` | i18n keys | `errors.<CODE>.title`, `errors.<CODE>.detail` in every locale |

Initial catalog: `ROUTE_NOT_FOUND` (404), `VALIDATION_FAILED` (400), `MALFORMED_REQUEST` (400),
`PAYLOAD_TOO_LARGE` (413), `INTERNAL_ERROR` (500), `SERVICE_UNAVAILABLE` (503), plus generic codes for
other framework statuses: `BAD_REQUEST` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403),
`CONFLICT` (409), `UNSUPPORTED_MEDIA_TYPE` (415), `TOO_MANY_REQUESTS` (429).

Note: Express answers an unsupported method on an existing path with 404, so there is no 405 code.

Invariant (tested): every code exists in the TypeScript catalog, in `docs/error-codes.md`, and in the
`errors` namespace of every locale.

## HealthReport

| Field | Type | Notes |
|---|---|---|
| `status` | `ok` \| `error` \| `shutting_down` | Overall result |
| `info` | map<dependency, { status: 'up' }> | Healthy dependencies |
| `error` | map<dependency, { status: 'down', message }> | Failing dependencies (no connection strings) |
| `details` | map<dependency, { status }> | All dependencies |

Dependencies: `database`, `cache`, `broker`. Liveness returns `{ "status": "ok" }` only.

## ConfigurationSetting

| Name | Required | Secret | Rule | Default |
|---|---|---|---|---|
| `NODE_ENV` | no | no | `development` \| `test` \| `production` | `development` |
| `PORT` | no | no | integer 1–65535 | `3100` |
| `DATABASE_URL` | yes | yes | `postgresql://` URL | — |
| `REDIS_URL` | yes | yes | `redis://` URL | — |
| `RABBITMQ_URL` | yes | yes | `amqp://` URL | — |
| `BODY_LIMIT_KB` | no | no | integer 1–10240 | `100` |
| `SHUTDOWN_TIMEOUT_MS` | no | no | integer 1000–60000 | `10000` |
| `READINESS_DRAIN_MS` | no | no | integer 0–30000, lower than `SHUTDOWN_TIMEOUT_MS` | `1000` |
| `LOG_LEVEL` | no | no | `fatal` \| `error` \| `warn` \| `info` \| `debug` \| `trace` | `info` |
| `LOG_PRETTY` | no | no | boolean string | `false` |

Rules: validated once at startup; an empty value counts as missing; the failure message lists every invalid name with the reason and never
prints values; `.env.example` lists every setting.
