# Feature Specification: Merchants and API Keys

**Feature Branch**: `001-merchants-and-api-keys`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "Merchants and API keys for the simulated payments API. An operator onboards a merchant, who receives a secret API key shown only once; the API stores only a hash. Merchants authenticate every request with their key, can list, create, rotate and revoke their keys, and can never see or change another merchant's data. Keys are compared in constant time and each key is rate limited."

## Clarifications

### Session 2026-12-18

- Q: Who creates merchants, given there is no sign-up flow? → A: An operator, through admin endpoints authenticated by a single operator key from the service configuration. Self-service sign-up is out of scope.
- Q: What happens to the old key when a merchant rotates it? → A: The old key stops working immediately and a new key is returned in the same response. A grace period is logged as an open question.
- Q: Can a merchant revoke its last active key? → A: No. The request is rejected with a conflict, so a merchant cannot lock itself out through the API. Recovery when a merchant loses every key secret is an open question.
- Q: How does a merchant learn that it was rate limited, and when to retry? → A: A `429` error with the standard error format and a `Retry-After` header in seconds; every authenticated response also carries the remaining quota.
- Q: What does a merchant see when it asks for a key that belongs to another merchant? → A: The same "not found" answer as for a key that does not exist, so it cannot learn which identifiers exist.
- Q: Are repeated failed authentication attempts limited? → A: Yes. Failed attempts are counted per client address; above a configurable number per minute (default 20) further attempts from that address get `429` until the window resets, so the operator key cannot be guessed and invalid keys cannot load the database.

## User Scenarios & Testing *(mandatory)*

Actors:

- **Operator**: the team running the payments platform. Onboards merchants with the operator key.
- **Merchant**: a business integrating with the API through its own server, using a secret API key.

### User Story 1 - Operator onboards a merchant and hands over its first key (Priority: P1)

The operator registers a merchant with a name and a contact email. The response contains the merchant and its first secret API key. The full key is shown in this response only; afterwards only a short, non-secret hint (prefix and last four characters) is ever shown.

**Why this priority**: Nothing else in the payments API can be used without a merchant and a key.

**Independent Test**: Create a merchant with the operator key, then call a merchant endpoint with the returned key and receive the merchant's own profile.

**Acceptance Scenarios**:

1. **Given** a valid operator key, **When** the operator creates a merchant with a name and email, **Then** the response is `201` with the merchant, and an API key whose full secret value appears in this response only.
2. **Given** a merchant already uses an email, **When** the operator creates another merchant with the same email (case-insensitive), **Then** the request is rejected with a conflict and nothing is created.
3. **Given** a missing or wrong operator key, or a merchant key, **When** the admin endpoint is called, **Then** the answer is `401` and nothing is created.
4. **Given** invalid input (name shorter than 2 or longer than 100 characters, malformed email, unknown fields), **When** the merchant is created, **Then** the answer is `400 VALIDATION_FAILED` listing every invalid field.
5. **Given** the merchant was created, **When** anyone inspects the stored data, **Then** the key's secret value is not stored anywhere, only a one-way hash of it.

---

### User Story 2 - Merchant authenticates every request with its key (Priority: P1)

Every merchant endpoint requires `Authorization: Bearer <api key>`. A valid, non-revoked key identifies the merchant; anything else gets the same `401` answer, whatever the reason, so an attacker learns nothing about which keys exist.

**Why this priority**: Authentication is the base of tenant isolation, which every later feature depends on.

**Independent Test**: Call the merchant profile endpoint with a valid key (200), no key, a malformed key, an unknown key and a revoked key (all four: identical 401 bodies apart from the request id).

**Acceptance Scenarios**:

1. **Given** a valid key, **When** the merchant calls `GET /v1/merchants/me`, **Then** it receives its own profile.
2. **Given** no key, a malformed key, an unknown key or a revoked key, **When** any merchant endpoint is called, **Then** the answer is `401 UNAUTHORIZED` with a `WWW-Authenticate: Bearer` header, and the body does not say which case it was.
3. **Given** endpoints that do not belong to a merchant (health checks, diagnostics), **When** they are called without a key, **Then** they answer normally.
4. **Given** a new endpoint added later without an explicit opt-out, **When** it is called without a key, **Then** it answers `401` (protected by default).

---

### User Story 3 - Merchant manages its keys: list, create, rotate, revoke (Priority: P2)

A merchant lists its keys (hint, creation date, last use, revocation date), creates an additional key, rotates a key (the old one stops working and a new one is returned once), and revokes a key it no longer trusts.

**Why this priority**: Key rotation and revocation are basic security hygiene and common interview topics, but onboarding and authentication come first.

**Independent Test**: With one key, create a second key, rotate the first one, revoke the second one, then list: the result shows the history and only the rotated replacement still works.

**Acceptance Scenarios**:

1. **Given** a merchant with keys, **When** it lists them, **Then** it sees only its own keys, newest first, each with its identifier, hint, creation date, last-use date and revocation date (if any), and never a secret value or hash.
2. **Given** more keys than fit in a page, **When** the merchant lists them with a page size, **Then** it receives that many and an opaque cursor that returns the next page; the last page has no cursor.
3. **Given** a merchant, **When** it creates a key, **Then** the response is `201` with the new key's secret value shown once, and the new key works immediately.
4. **Given** an active key, **When** the merchant rotates it, **Then** the old key stops working at once, and the response is `201` with a new key shown once.
5. **Given** an active key that is not the merchant's only active key, **When** the merchant revokes it, **Then** the answer is `204` and the key stops working at once; revoking it again also answers `204`.
6. **Given** the merchant's only active key, **When** it tries to revoke it, **Then** the answer is `409 LAST_ACTIVE_KEY` and the key keeps working.
7. **Given** a revoked key, **When** the merchant tries to rotate it, **Then** the answer is `409 API_KEY_REVOKED`.

---

### User Story 4 - Merchants are isolated from each other (Priority: P1)

A merchant can never read, rotate or revoke another merchant's keys, nor see another merchant's profile, even by guessing identifiers.

**Why this priority**: Tenant isolation is non-negotiable in a payments system (constitution principle VI).

**Independent Test**: With two merchants A and B, merchant A tries to list, rotate and revoke B's key by its identifier: every attempt answers `404 RESOURCE_NOT_FOUND` and B's key keeps working; A's list never contains B's keys.

**Acceptance Scenarios**:

1. **Given** merchants A and B, **When** A rotates or revokes a key identifier that belongs to B, **Then** the answer is `404 RESOURCE_NOT_FOUND`, identical to the answer for an identifier that does not exist, and B's key is unchanged.
2. **Given** merchants A and B, **When** A lists its keys, **Then** none of B's keys appear.
3. **Given** a malformed key identifier in the path, **When** any key endpoint is called, **Then** the answer is `400 VALIDATION_FAILED` for `params.id`.

---

### User Story 5 - Each key is rate limited (Priority: P2)

Each API key may make a configured number of requests per minute. Above it, requests get `429 TOO_MANY_REQUESTS` with a `Retry-After` header until the window resets. One noisy key does not affect another key, even of the same merchant.

**Why this priority**: Protects the platform from a single misbehaving integration; expected in any public API.

**Independent Test**: With the limit set to 5 per minute, send 6 requests with one key (the 6th gets 429 with `Retry-After`), then a request with another key (succeeds).

**Acceptance Scenarios**:

1. **Given** a limit of N requests per minute, **When** a key sends request N+1 within the window, **Then** the answer is `429 TOO_MANY_REQUESTS` in the standard error format with `Retry-After` (whole seconds, at least 1).
2. **Given** an authenticated response, **When** it is read, **Then** it carries the limit, the remaining requests and the seconds until reset.
3. **Given** key 1 is rate limited, **When** key 2 (same or other merchant) sends a request, **Then** it succeeds.
4. **Given** the service runs as several instances, **When** one key sends requests to different instances, **Then** they share one counter (the count is not per instance).
5. **Given** the shared counter store is unavailable or not answering, **When** a request arrives, **Then** it is served without noticeable delay (fail open) and the failure is logged, so a cache outage does not take the API down.
6. **Given** one key, **When** it spreads N+1 requests over different endpoints within the window, **Then** the last one is rejected: the limit is per key, not per endpoint.
7. **Given** a client address that failed authentication more than the configured number of times within a minute, **When** it tries again (with any key), **Then** the answer is `429 TOO_MANY_REQUESTS` with `Retry-After`.

### Edge Cases

- A key value with extra whitespace, wrong prefix or wrong length is "malformed" and answered like any other invalid key (401), without touching the database.
- Two requests (authenticated with another key) rotate the same key at the same time: exactly one succeeds; the others get `409 API_KEY_REVOKED`, and only one replacement key exists.
- Two requests revoke the last two active keys at the same time: at least one active key remains.
- The operator key is configured with a weak value (shorter than 32 characters): the service refuses to start, like any invalid setting.
- `last used` is updated at most once per minute per key, so authentication does not write to the database on every request.
- A merchant email is stored and compared in lower case; surrounding whitespace is trimmed.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The operator MUST be able to create a merchant with a name (2–100 characters) and a contact email (unique, case-insensitive) using the operator key from the service configuration.
- **FR-002**: Creating a merchant MUST also create its first API key and return the key's secret value in that response only.
- **FR-003**: API keys MUST be generated with at least 256 bits of randomness, follow a recognizable test-mode format (`sk_test_` followed by a lookup prefix and the secret), and be stored only as a one-way hash plus a non-secret hint (prefix and last four characters).
- **FR-004**: Every endpoint MUST require a valid key unless it is explicitly marked public; health checks and diagnostics are public; admin endpoints require the operator key and reject merchant keys.
- **FR-005**: Key verification MUST compare hashes in constant time and MUST NOT reveal through the response whether a key exists, is revoked or is malformed; all failures answer `401 UNAUTHORIZED` with `WWW-Authenticate: Bearer`.
- **FR-006**: A merchant MUST be able to read its own profile (`id`, `name`, `email`, `createdAt`).
- **FR-007**: A merchant MUST be able to list its keys with cursor pagination (page size 1–100, default 20, newest first), showing `id`, `hint`, `createdAt`, `lastUsedAt` and `revokedAt`, never the secret or its hash.
- **FR-008**: A merchant MUST be able to create a new key, rotate an active key (revoke and replace in one step) and revoke a key; rotate and create return the new secret once.
- **FR-009**: Revoking a merchant's last active key MUST be rejected with `409 LAST_ACTIVE_KEY`; rotating a revoked key MUST be rejected with `409 API_KEY_REVOKED`; revoking an already revoked key succeeds with no change.
- **FR-010**: Concurrent rotations or revocations MUST leave a consistent state: one replacement per rotated key and at least one active key per merchant.
- **FR-011**: A merchant MUST NOT be able to read or change another merchant's data; an identifier belonging to another merchant MUST be answered exactly like a non-existent one (`404 RESOURCE_NOT_FOUND`).
- **FR-012**: Each API key MUST be limited to a configurable number of requests per minute (default 100), counted across all instances; over the limit the answer is `429 TOO_MANY_REQUESTS` with `Retry-After`; authenticated responses carry the limit, remaining requests and reset time.
- **FR-013**: If the rate-limit counter store is unavailable or slow, requests MUST still be served after at most a short bounded wait (≤ 250 ms) and the failure logged.
- **FR-018**: Failed authentication attempts MUST be counted per client address and limited to a configurable number per minute (default 20); above it, the answer is `429 TOO_MANY_REQUESTS` with `Retry-After`, before any key lookup.
- **FR-014**: A key's last-use time MUST be recorded at most once per minute per key.
- **FR-015**: New error codes `LAST_ACTIVE_KEY`, `API_KEY_REVOKED` and `MERCHANT_EMAIL_TAKEN` (409) MUST exist in the error catalog with English and Brazilian Portuguese messages.
- **FR-016**: The operator key MUST be a required secret setting of at least 32 characters; the service refuses to start otherwise.
- **FR-017**: Logs MUST NOT contain API key values, the operator key or key hashes.

### Key Entities *(include if feature involves data)*

- **Merchant**: a business using the API. Name, contact email (unique), creation and update times. Owns API keys (and, in later features, payments).
- **API key**: a secret credential of one merchant. Lookup prefix (unique), hash of the full key, hint (prefix + last four), creation time, last-use time, revocation time. A key is active while not revoked.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator can onboard a merchant and the merchant can make its first authenticated request in under 1 minute, following the README.
- **SC-002**: 100% of cross-merchant access attempts in the isolation test suite answer exactly like requests for non-existent identifiers.
- **SC-003**: 0 key secret values or hashes appear in stored hints, API responses after creation, or logs (verified by automated tests).
- **SC-004**: With a limit of N per minute, request N+1 from the same key within the window is rejected 100% of the time, while another key is unaffected.
- **SC-005**: Under 20 concurrent rotations of the same key, exactly one succeeds and exactly one replacement key exists.
- **SC-006**: Authentication of a request with a valid key adds less than 20 ms at the 95th percentile on the local stack.

## Assumptions

- Only test-mode keys (`sk_test_`) exist; the project never handles real money (constitution I).
- Merchant self-service sign-up, dashboards, user accounts and roles inside a merchant are out of scope.
- One operator key is enough for a portfolio project; operator key rotation means changing the configuration and restarting.
- Idempotency keys for write endpoints arrive with feature 002, which applies them to these endpoints too (recorded as a constitution deviation in the plan).
- The rate limit is a fixed window per minute; sliding windows or per-endpoint limits are out of scope.
- Emails are not verified; they are contact data only.
