# Error codes

Every error response is an [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) Problem Details
document (`Content-Type: application/problem+json`). Clients should branch on `code`, which is stable
and never translated; `title`, `detail` and field `message`s follow the `Accept-Language` header
(`en` by default, `pt-BR` supported) and may change wording at any time.

```json
{
  "type": "https://github.com/wesley-rfa/payments-api/blob/main/docs/error-codes.md#validation_failed",
  "title": "Validation failed",
  "status": 400,
  "detail": "One or more fields are invalid. See the errors list for details.",
  "instance": "/v1/diagnostics/validation",
  "code": "VALIDATION_FAILED",
  "requestId": "5b0e1f7c-8f9c-4c55-9d8f-0d4b3f8a2e11",
  "errors": [
    {
      "path": "body.amount",
      "code": "too_small",
      "message": "must be at least 1"
    }
  ]
}
```

| Field       | Meaning                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `type`      | Link to this page, at the code's section                                                                                               |
| `title`     | Short summary of the code, translated                                                                                                  |
| `status`    | HTTP status; each code always uses the same one                                                                                        |
| `detail`    | Explanation of this occurrence, translated                                                                                             |
| `instance`  | Request path, without the query string                                                                                                 |
| `code`      | Stable machine-readable code (below)                                                                                                   |
| `requestId` | Same as the `X-Request-Id` response header; quote it when reporting a problem                                                          |
| `errors`    | Only for `VALIDATION_FAILED`: `path` (prefixed by `body`, `query` or `params`), `code` (validator issue code) and translated `message` |

## BAD_REQUEST

- **Status:** 400
- **Title (en):** Bad request
- **When:** The request is invalid in a way no more specific code describes (for example, an HTTP status the API does not map to its own code).

## VALIDATION_FAILED

- **Status:** 400
- **Title (en):** Validation failed
- **When:** A body, query or path parameter breaks its schema. The `errors` array lists every invalid field.

## MALFORMED_REQUEST

- **Status:** 400
- **Title (en):** Malformed request
- **When:** The body is declared as JSON but cannot be parsed.

## UNAUTHORIZED

- **Status:** 401
- **Title (en):** Unauthorized
- **When:** Credentials are missing or invalid. The answer is the same whether the key is missing, malformed, unknown or revoked, and it carries `WWW-Authenticate: Bearer`.

## FORBIDDEN

- **Status:** 403
- **Title (en):** Forbidden
- **When:** The credentials are valid but do not allow this action.

## ROUTE_NOT_FOUND

- **Status:** 404
- **Title (en):** Route not found
- **When:** No route matches the method and path (including an unsupported method on an existing path).

## RESOURCE_NOT_FOUND

- **Status:** 404
- **Title (en):** Resource not found
- **When:** The route exists but the resource it names does not (for example, an unknown id).

## CONFLICT

- **Status:** 409
- **Title (en):** Conflict
- **When:** The request conflicts with the current state of a resource.

## MERCHANT_EMAIL_TAKEN

- **Status:** 409
- **Title (en):** Email already in use
- **When:** The operator creates a merchant with an email that another merchant already uses. Emails are compared ignoring letter case and surrounding spaces.

## LAST_ACTIVE_KEY

- **Status:** 409
- **Title (en):** Last active key
- **When:** A merchant tries to revoke its only active API key. Create another key first, so the merchant never locks itself out.

## API_KEY_REVOKED

- **Status:** 409
- **Title (en):** API key revoked
- **When:** A merchant tries to rotate a key that is already revoked.

## IDEMPOTENCY_KEY_REQUIRED

- **Status:** 400
- **Title (en):** Idempotency key required
- **When:** A payment is created without an `Idempotency-Key` header.

## IDEMPOTENCY_KEY_MISMATCH

- **Status:** 422
- **Title (en):** Idempotency key reused
- **When:** An idempotency key is reused with a different request: another endpoint, or another body. For payments, also when the key already created a payment with different values, at any time.

## IDEMPOTENCY_KEY_IN_PROGRESS

- **Status:** 409
- **Title (en):** Request in progress
- **When:** A request with the same idempotency key is still running after this one waited 10 seconds for it. Comes with `Retry-After`.

## PAYMENT_INVALID_TRANSITION

- **Status:** 409
- **Title (en):** Invalid payment transition
- **When:** The action (`confirm`, `capture`, `cancel`, `refund`) is not allowed from the payment's current status; a refund needs a `captured` payment. The detail names both, and `details` carries `currentStatus` and `action`. Nothing changes.

## REFUND_EXCEEDS_REFUNDABLE

- **Status:** 409
- **Title (en):** Refund above the refundable amount
- **When:** The refund amount is above what is still refundable: the captured amount minus succeeded refunds minus pending ones (feature 006). An omitted amount with nothing left is the same error. `details.refundableAmount` gives the most that can be refunded now, in minor units. Nothing changes.

## WEBHOOK_URL_NOT_ALLOWED

- **Status:** 422
- **Title (en):** Webhook URL not allowed
- **When:** A webhook endpoint URL is not HTTPS, or points to a loopback, private, link-local or reserved address (feature 005). The detail says which. Nothing is registered or changed.

## WEBHOOK_ENDPOINT_LIMIT

- **Status:** 409
- **Title (en):** Too many webhook endpoints
- **When:** The merchant already has the maximum number of webhook endpoints (10).

## WEBHOOK_DELIVERY_NOT_RETRYABLE

- **Status:** 409
- **Title (en):** Delivery still in progress
- **When:** A merchant asks to resend a webhook delivery that is still pending. Only delivered or dead deliveries can be sent again.

## PROVIDER_UNAVAILABLE

- **Status:** 503
- **Title (en):** Payment provider unavailable
- **When:** The payment provider was unavailable on every attempt, or did not answer in time. The payment is unchanged; retry later (a repeated confirmation gets the outcome the provider recorded). Comes with `Retry-After`.

## PAYLOAD_TOO_LARGE

- **Status:** 413
- **Title (en):** Payload too large
- **When:** The body is larger than the configured limit (`BODY_LIMIT_KB`, 100 KB by default).

## UNSUPPORTED_MEDIA_TYPE

- **Status:** 415
- **Title (en):** Unsupported media type
- **When:** The body declares a charset or content encoding the API does not accept. A body sent without `Content-Type: application/json` is not parsed, so a route that needs one answers `VALIDATION_FAILED` instead.

## TOO_MANY_REQUESTS

- **Status:** 429
- **Title (en):** Too many requests
- **When:** The client sent too many requests in a time window: more than `RATE_LIMIT_PER_MINUTE` requests with one API key, or, after `AUTH_FAILURE_LIMIT_PER_MINUTE` failed authentications from one client address within a minute, any further attempt from it (even with a valid key). The `Retry-After` header says how many seconds to wait.

## INTERNAL_ERROR

- **Status:** 500
- **Title (en):** Internal error
- **When:** An unexpected failure. Details are logged with the request id and never returned.

## SERVICE_UNAVAILABLE

- **Status:** 503
- **Title (en):** Service unavailable
- **When:** A dependency the request needs is unavailable, or the request could not get a database connection or lock in time. Lock and connection waits come with `Retry-After`.
