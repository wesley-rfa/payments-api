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
- **When:** Credentials are missing or invalid.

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
- **When:** The client sent too many requests in a time window.

## INTERNAL_ERROR

- **Status:** 500
- **Title (en):** Internal error
- **When:** An unexpected failure. Details are logged with the request id and never returned.

## SERVICE_UNAVAILABLE

- **Status:** 503
- **Title (en):** Service unavailable
- **When:** A dependency the request needs is unavailable.
