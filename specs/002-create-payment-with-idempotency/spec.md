# Feature Specification: Create Payment with Idempotency

**Feature Branch**: `002-create-payment-with-idempotency`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "A merchant creates a payment (amount in minor units and an ISO 4217 currency) with an idempotency key, so a retried or duplicated request never creates a second payment, even when identical requests arrive at the same time. The merchant can read one payment and list its payments with cursor pagination. Idempotency keys also apply to the existing write endpoints."

## Clarifications

### Session 2026-12-18

- Q: What state does a new payment start in, given the payment lifecycle arrives in feature 003? → A: `pending`. This feature only records the payment; authorizing, capturing, failing and canceling it belong to feature 003.
- Q: Is the idempotency key required when creating a payment? → A: Yes, on payment creation it is required (`400 IDEMPOTENCY_KEY_REQUIRED` without it), because a duplicated payment is the costliest mistake. On the other write endpoints it is optional: without it they behave as today.
- Q: What happens when a second request with the same key arrives while the first is still running? → A: The second request waits for the first one (up to a short bounded time, 10 seconds) and then returns the same result. If the first one is still running after that, the answer is `409 IDEMPOTENCY_KEY_IN_PROGRESS` with `Retry-After`.
- Q: What happens when a key is reused with a different request? → A: `422 IDEMPOTENCY_KEY_MISMATCH`; nothing is executed. A request is "the same" when it goes to the same endpoint with the same body.
- Q: Which results are remembered? → A: Only successful results (2xx). When the request fails (validation, conflict, server error), the key is released and the client may retry with the same key, which runs the request again.
- Q: What does a replay return when the original response contained a new API key secret? → A: The same response with the secret withheld (`key: null`); the rest (id, hint) is identical. Storing the secret for replays would break the rule that only hashes of keys are stored (constitution VI). The client can rotate or create a key again.
- Q: Does a payment's idempotency key ever expire? → A: No. On payment creation a key stays bound to its payment forever: the same request (same amount, currency, description and metadata; omitted description equals null, omitted metadata equals `{}`) returns that payment, and a different request gets `422 IDEMPOTENCY_KEY_MISMATCH`, even years later. The 24-hour memory applies to replays of the other endpoints and to the exact stored response.
- Q: Which currencies are accepted? → A: `BRL`, `USD` and `EUR`, all with two decimal places. Other currencies are an open question.

## User Scenarios & Testing *(mandatory)*

Actors:

- **Merchant**: a business integrating through its own server with its secret API key (feature 001).
- **Operator**: the team running the platform (feature 001); uses idempotency keys on merchant onboarding.

### User Story 1 - Merchant creates a payment (Priority: P1)

A merchant sends the amount in minor units (for example `1050` for 10.50), a currency, and optionally a description and metadata (its own order id, for example). The payment is created in the `pending` state and returned with its id.

**Why this priority**: A payment is the core object of the API; every later feature (state machine, events, webhooks, refunds) works on it.

**Independent Test**: Create a payment with a valid key and an idempotency key, receive `201` with the payment, then read it back by id.

**Acceptance Scenarios**:

1. **Given** a valid merchant key and an idempotency key, **When** the merchant creates a payment of `1050 BRL`, **Then** the answer is `201` with the payment: `id`, `amount: 1050`, `currency: "BRL"`, `status: "pending"`, `description`, `metadata`, `createdAt`, `updatedAt`.
2. **Given** an amount that is not a positive integer (zero, negative, decimal, a string) or above the maximum, a currency outside the accepted list or in lower case, a description over 255 characters, metadata over the limits, or unknown fields, **When** the payment is created, **Then** the answer is `400 VALIDATION_FAILED` listing every invalid field, and nothing is created.
3. **Given** no idempotency key, **When** the merchant creates a payment, **Then** the answer is `400 IDEMPOTENCY_KEY_REQUIRED` and nothing is created.
4. **Given** an idempotency key that is empty, longer than 255 characters or has characters outside printable ASCII, **When** any write endpoint is called, **Then** the answer is `400 VALIDATION_FAILED` for the header and nothing is executed.

---

### User Story 2 - A retried or duplicated request never creates a second payment (Priority: P1)

Networks fail: a merchant may not receive the answer and send the request again, or its system may send the same request twice at once. With the same idempotency key, the API executes the request once and every attempt receives the same answer.

**Why this priority**: Double charges are the classic payment bug; this guarantee is what the API is judged on.

**Independent Test**: Send the same creation request with the same key twice in a row, then 50 times at once: exactly one payment exists, and all answers are `201` with identical bodies; replays are marked as replays.

**Acceptance Scenarios**:

1. **Given** a payment was created with key `K`, **When** the same request is sent again with `K`, **Then** the answer is the same status and body as the first one, with an `Idempotent-Replayed: true` header, and no new payment exists.
2. **Given** 50 identical requests with key `K` arrive at the same time, **When** they are processed, **Then** exactly one payment is created and all 50 answers are `201` with the same body.
3. **Given** key `K` was used for one request, **When** a request with a different body or to a different endpoint uses `K`, **Then** the answer is `422 IDEMPOTENCY_KEY_MISMATCH` and nothing is executed.
4. **Given** a request with key `K` failed (for example `400 VALIDATION_FAILED`), **When** the merchant retries with `K` and a corrected body, **Then** the request is executed normally.
5. **Given** two merchants use the same key value `K`, **When** each creates a payment, **Then** each gets its own payment: keys are scoped to the caller.
6. **Given** a payment was created with key `K` more than 24 hours ago, **When** the same request is sent with `K`, **Then** the answer is `201` with that same payment (no new payment); **When** a different request is sent with `K`, **Then** the answer is `422 IDEMPOTENCY_KEY_MISMATCH`.
7. **Given** the server stopped in the middle of a request with key `K`, **When** the merchant retries with `K`, **Then** at most one payment exists for `K` and the answer describes it.

---

### User Story 3 - Merchant reads and lists its payments (Priority: P2)

A merchant reads one payment by id and lists its payments, newest first, page by page.

**Why this priority**: Merchants reconcile what they created; lists are also how a reviewer sees the data.

**Independent Test**: Create 3 payments, list with page size 2 (2 items and a cursor), follow the cursor (1 item, no cursor), and read one by id.

**Acceptance Scenarios**:

1. **Given** a payment of the merchant, **When** it is read by id, **Then** the answer is `200` with the payment.
2. **Given** an id that does not exist, belongs to another merchant or is not a valid id, **When** it is read, **Then** the answer is `404 RESOURCE_NOT_FOUND` (or `400 VALIDATION_FAILED` for a malformed id), identical for the first two cases.
3. **Given** several payments, **When** the merchant lists them, **Then** they come newest first, with page size 1–100 (default 20) and an opaque cursor for the next page, and contain only its own payments.

---

### User Story 4 - Existing write endpoints accept idempotency keys (Priority: P2)

Onboarding a merchant (operator), creating a key, rotating a key and revoking a key accept the same optional idempotency key, so their retries are safe too.

**Why this priority**: The constitution requires every write endpoint to be idempotent; feature 001 deferred this to now.

**Independent Test**: Rotate a key twice with the same idempotency key: the second answer is the replay of the first (same new key value), and only one replacement key exists.

**Acceptance Scenarios**:

1. **Given** a key rotation with idempotency key `K` succeeded, **When** it is retried with `K`, **Then** the same response is returned as a replay, with the new key's id and hint but its secret withheld (`key: null`), and no other key is created.
2. **Given** the operator onboarded a merchant with key `K`, **When** the request is retried with `K`, **Then** the same response is replayed (the first key's secret withheld) and no second merchant exists; the operator's idempotency keys are separate from every merchant's.
3. **Given** no idempotency key, **When** these endpoints are called, **Then** they behave exactly as in feature 001.

### Edge Cases

- A response that contains a new API key secret is stored without the secret; its replay returns `key: null` (see Clarifications and open questions).
- A request with the same key and the same body but a different `Accept-Language` is the same request: the replay returns the stored body.
- Body comparison ignores the order of fields and whitespace (`{"a":1,"b":2}` equals `{ "b": 2, "a": 1 }`).
- A key whose request crashed, or ended with an unexpected server error (where the outcome is unknown), stays locked for 60 seconds and then becomes usable again, so the client is not blocked forever. Known errors (validation, conflicts) release the key at once.
- After such a crash, a payment is still never duplicated (the key is bound to the payment). For the other write endpoints, "executed once" holds when the original request finishes within 60 seconds; a retry after a crash may execute them again (for example, create a second API key). This is documented as a known limit.
- Text fields (description, metadata keys and values) must not contain control characters (such as the NUL character); they are rejected with `400 VALIDATION_FAILED`.
- A path with a trailing slash or different letter case (`/v1/payments/`) is the same endpoint for idempotency purposes.
- Rate limiting counts replays like any request; failed authentication never reaches idempotency.
- Metadata: at most 20 keys; keys 1–40 characters; values strings of at most 500 characters.
- The maximum amount is 999,999,999,999 minor units (a technical bound that keeps amounts exact); business limits per currency are an open question.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: A merchant MUST be able to create a payment with `amount` (integer minor units, 1 to 999,999,999,999), `currency` (one of `BRL`, `USD`, `EUR`, upper case), an optional `description` (up to 255 characters) and optional `metadata` (string-to-string map, limits in Edge Cases).
- **FR-002**: A new payment MUST start in the `pending` state and belong to the merchant who created it.
- **FR-003**: Payment creation MUST require an `Idempotency-Key` header; without it the answer is `400 IDEMPOTENCY_KEY_REQUIRED`.
- **FR-004**: Every other write endpoint (onboard merchant, create key, rotate key, revoke key) MUST accept an optional `Idempotency-Key` header with the same behavior.
- **FR-005**: An idempotency key MUST be 1–255 printable ASCII characters and is scoped to the caller (each merchant, and the operator, has its own keys).
- **FR-006**: For a key already used successfully with the same request (same method, endpoint and body, compared ignoring field order and whitespace) within 24 hours, the API MUST return the stored status and body without executing the request again, with the header `Idempotent-Replayed: true`.
- **FR-007**: For a key used with a different request, the API MUST answer `422 IDEMPOTENCY_KEY_MISMATCH` without executing it.
- **FR-008**: When requests with the same key arrive concurrently, at most one MUST execute at a time; the others MUST wait up to 10 seconds and return its result, or answer `409 IDEMPOTENCY_KEY_IN_PROGRESS` with `Retry-After` if it is still running. If the executing request fails with a known error, one waiting request may execute in its place.
- **FR-009**: Only successful (2xx) results MUST be stored. When a request fails with a known error (4xx, or the service-unavailable answer to a lock timeout), its key MUST be released so a retry executes again; after an unexpected error the key stays locked until it goes stale (FR-010).
- **FR-010**: A key whose request did not finish (the server stopped, or an unexpected error) MUST become usable again after 60 seconds; even then, at most one payment MUST ever exist per merchant and idempotency key.
- **FR-011**: Stored responses MUST be kept for 24 hours after first use and deleted afterwards; after that, other write endpoints treat the key as new, while a payment key stays bound to its payment (see Clarifications).
- **FR-012**: A merchant MUST be able to read one of its payments by id and list its payments with cursor pagination (page size 1–100, default 20, newest first).
- **FR-013**: Another merchant's payment MUST be answered exactly like a non-existent one (`404 RESOURCE_NOT_FOUND`).
- **FR-014**: New error codes `IDEMPOTENCY_KEY_REQUIRED` (400), `IDEMPOTENCY_KEY_MISMATCH` (422) and `IDEMPOTENCY_KEY_IN_PROGRESS` (409) MUST exist in the error catalog with English and Brazilian Portuguese messages.
- **FR-015**: Amounts MUST be stored and returned as integers; no floating point anywhere.
- **FR-018**: Description and metadata keys and values MUST NOT contain control characters (U+0000–U+001F, U+007F).
- **FR-016**: Stored responses MUST NOT contain API key secrets: they are withheld (`key: null`) in the stored copy and therefore in replays.
- **FR-017**: Logs MUST NOT contain stored response bodies; they may contain the idempotency key and whether a request was a replay.

### Key Entities *(include if feature involves data)*

- **Payment**: money a merchant wants to collect. Amount (minor units), currency, status (`pending` in this feature), description, metadata, the idempotency key that created it, creation and update times. Belongs to one merchant.
- **Idempotency record**: the memory of one keyed request of one caller. Key, caller, request fingerprint (method, endpoint, body), state (in progress or completed), stored status and body, lock time, creation and expiry times.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Under 50 concurrent identical payment requests with the same key, exactly 1 payment exists and 100% of the answers are `201` with the same body (same JSON, same field order).
- **SC-002**: 100% of retries with the same key and request within 24 hours return the original answer without creating anything.
- **SC-003**: 100% of reuses of a key with a different request are rejected without side effects.
- **SC-004**: 100% of cross-merchant payment reads answer exactly like reads of non-existent payments.
- **SC-005**: A replayed answer is returned in under 50 ms at the 95th percentile on the local stack.
- **SC-006**: A merchant can create its first payment within 2 minutes of receiving its API key, following the README.

## Assumptions

- Payments are created `pending` only; the lifecycle (authorize, capture, fail, cancel) and the simulated provider are feature 003.
- No customer, card or payment method data in this feature (constitution I: no real card data).
- Accepted currencies are `BRL`, `USD`, `EUR` with two decimal places; adding others is an open question.
- The 999,999,999,999 maximum is a technical safety bound, not a business limit.
- Payment search and filters beyond pagination are out of scope.
- Idempotency is implemented by hand, not with a library (constitution IV).
- Technical bounds chosen for this feature (metadata 20 keys / 40 / 500 characters, description 255, 24-hour retention, 10-second wait, 60-second stale lock) are recorded in `docs/decisions.md`; whether they suit merchants is open question 11.
