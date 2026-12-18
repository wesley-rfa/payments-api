# Feature Specification: Payment State Machine and Fake Provider

**Feature Branch**: `003-payment-state-machine-and-fake-provider`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "A pending payment moves through its lifecycle: the merchant confirms it with a test payment method and a simulated payment provider authorizes or declines it; an authorized payment can be captured or canceled. Only valid transitions are allowed, concurrent requests on the same payment never produce two transitions, and every change is recorded in the payment's history, which the merchant can read. No real provider and no real card data: the provider is simulated and its outcome is chosen by test payment method tokens."

## Clarifications

### Session 2026-12-18

- Q: Which states and transitions exist in this feature, given refunds arrive in feature 006? → A: `pending → authorized | failed | canceled`, `authorized → captured | canceled`. `captured`, `failed` and `canceled` are final in this feature; `captured → refunded` belongs to feature 006.
- Q: How does the merchant say which card to charge, without real card data? → A: With a test payment method token from a fixed list (for example `pm_test_success`, `pm_test_declined`). The token decides what the simulated provider answers. No card number, expiry or CVC is ever accepted.
- Q: What happens to the payment when the provider is unavailable or does not answer in time? → A: The payment stays `pending` and the answer is `503 PROVIDER_UNAVAILABLE` with `Retry-After`. The merchant may confirm again later; the provider recognizes the repeated attempt and returns the outcome of the first one, so a slow authorization is never charged twice. Only a definite decline moves the payment to `failed`.
- Q: Is a capture always for the full authorized amount? → A: Yes. Partial capture is an open question.
- Q: Does an authorization expire if it is never captured? → A: Not in this feature. Automatic expiry is an open question.
- Q: Does canceling a `pending` payment call the provider? → A: Yes, always. A confirmation that timed out may have been authorized at the provider while the payment stayed `pending`; canceling must release that hold. When nothing was authorized, the provider answers that there was nothing to void.
- Q: What if a retried confirmation sends a different payment method? → A: The provider returns the outcome of the first attempt, and the payment records the payment method of that first attempt, so the payment never shows a method that contradicts its result.
- Q: Is the idempotency key required on confirm, capture and cancel? → A: Optional, like the other write endpoints except payment creation. Without it, a repeated call gets `409 PAYMENT_INVALID_TRANSITION` because the state already changed; with it, the original answer is replayed.

## User Scenarios & Testing *(mandatory)*

Actors:

- **Merchant**: a business integrating through its own server with its secret API key (feature 001).
- **Provider**: the payment provider that authorizes, captures and voids. In this project it is a simulated adapter that never moves real money.

### User Story 1 - Merchant confirms a payment and the provider authorizes or declines it (Priority: P1)

The merchant confirms a `pending` payment with a test payment method. The simulated provider authorizes it (the payment becomes `authorized`) or declines it (the payment becomes `failed`, with a reason).

**Why this priority**: Authorization is the first real step of a payment; every later step depends on it.

**Independent Test**: Create a payment, confirm it with `pm_test_success`, and read it back as `authorized`; create another, confirm it with `pm_test_declined`, and read it back as `failed` with the decline reason.

**Acceptance Scenarios**:

1. **Given** a `pending` payment, **When** the merchant confirms it with `pm_test_success`, **Then** the answer is `200` with the payment in `authorized`, and `authorizedAt` is set.
2. **Given** a `pending` payment, **When** the merchant confirms it with `pm_test_declined` or `pm_test_insufficient_funds`, **Then** the answer is `200` with the payment in `failed`, `failureCode` is `card_declined` or `insufficient_funds`, and `failedAt` is set.
3. **Given** a missing payment method, or one that is not in the accepted list (including anything that looks like a card number), **When** the merchant confirms, **Then** the answer is `400 VALIDATION_FAILED` and the payment does not change.
4. **Given** a payment that is not `pending`, **When** the merchant confirms it, **Then** the answer is `409 PAYMENT_INVALID_TRANSITION` naming the current state and the requested action, and the payment does not change.
5. **Given** another merchant's payment id or an unknown id, **When** the merchant confirms it, **Then** the answer is `404 RESOURCE_NOT_FOUND`, identical in both cases.

---

### User Story 2 - Provider outages never charge twice and never lose a payment (Priority: P1)

The provider may be down or slow. The merchant must get a clear answer it can retry, the payment must stay usable, and a retry must not authorize twice.

**Why this priority**: Timeouts with an unknown outcome are where real double charges come from.

**Independent Test**: Confirm with `pm_test_provider_unavailable` and receive `503` with the payment still `pending`; confirm with `pm_test_timeout`, receive `503`, confirm again and receive the authorization that the provider had recorded, with exactly one authorization at the provider.

**Acceptance Scenarios**:

1. **Given** the provider is unavailable, **When** the merchant confirms, **Then** the answer is `503 PROVIDER_UNAVAILABLE` with `Retry-After`, and the payment stays `pending`.
2. **Given** the provider does not answer within the time limit, **When** the merchant confirms, **Then** the answer is `503 PROVIDER_UNAVAILABLE` with `Retry-After`, and the payment stays `pending`.
3. **Given** a confirmation that timed out, **When** the merchant confirms the same payment again (with any test payment method), **Then** the provider returns the outcome of the first attempt, the payment moves to that state and records the first attempt's payment method; the provider holds exactly one authorization for the payment.
5. **Given** a confirmation that timed out, **When** the merchant cancels the `pending` payment instead, **Then** the provider voids the authorization it had recorded and the payment is `canceled`; no hold is left at the provider.
6. **Given** the provider does not answer within the time limit during a capture or cancel of an `authorized` payment, **When** the merchant tries again, **Then** the provider returns the outcome it recorded and the payment moves to that state, with one capture or void at the provider.
4. **Given** the provider fails once and answers on an automatic retry within the same request, **When** the merchant confirms, **Then** the answer reflects the provider's answer; the merchant never sees the transient failure.

---

### User Story 3 - Merchant captures or cancels an authorized payment (Priority: P1)

After authorization the merchant captures the payment to collect the money, or cancels it to release the hold. A `pending` payment can also be canceled before confirmation.

**Why this priority**: Without capture there is no money collected; without cancel, a hold can never be released.

**Independent Test**: Authorize a payment, capture it and read it back as `captured`; authorize another, cancel it and read it back as `canceled`; cancel a `pending` payment directly.

**Acceptance Scenarios**:

1. **Given** an `authorized` payment, **When** the merchant captures it, **Then** the provider captures the full amount and the answer is `200` with the payment in `captured`, with `capturedAt` set.
2. **Given** an `authorized` payment, **When** the merchant cancels it, **Then** the provider voids the authorization and the answer is `200` with the payment in `canceled`, with `canceledAt` set.
3. **Given** a `pending` payment, **When** the merchant cancels it, **Then** the provider is asked to void any authorization it may hold for the payment (it answers "nothing to void" when there is none) and the answer is `200` with the payment in `canceled`.
4. **Given** a payment in a state where the action is not allowed (capture of `pending`, `failed`, `canceled` or `captured`; cancel of `captured`, `failed` or `canceled`), **When** the merchant tries it, **Then** the answer is `409 PAYMENT_INVALID_TRANSITION` and nothing changes.
5. **Given** the provider is unavailable during capture or cancel of an `authorized` payment, **When** the merchant tries it, **Then** the answer is `503 PROVIDER_UNAVAILABLE` and the payment stays `authorized`.

---

### User Story 4 - Concurrent requests on one payment change it once (Priority: P1)

A merchant's systems may send a capture and a cancel at the same moment, or the same confirm twice. Exactly one transition may win; the others see the new state.

**Why this priority**: Lost updates and double transitions are the other classic payment bug (constitution III).

**Independent Test**: Send 20 concurrent captures, then a capture and a cancel at the same moment, on authorized payments: exactly one succeeds each time, the others get `409`, and the history shows a single transition.

**Acceptance Scenarios**:

1. **Given** an `authorized` payment, **When** 20 capture requests arrive at the same time (without idempotency keys), **Then** exactly one answer is `200`, the rest are `409 PAYMENT_INVALID_TRANSITION`, the provider captured once, and the history has one `captured` entry.
2. **Given** an `authorized` payment, **When** a capture and a cancel arrive at the same time, **Then** exactly one succeeds, the payment ends in that state, and the other gets `409`.
3. **Given** a `pending` payment, **When** 10 confirmations arrive at the same time, **Then** the provider authorizes once and the payment is `authorized` once.

---

### User Story 5 - Merchant reads the payment's history (Priority: P2)

Each payment keeps an ordered history of what happened to it: creation and every state change, with the time, the previous and new state, and the reason for failures. The merchant reads it to audit or debug a payment.

**Why this priority**: An audit trail is expected of any payment system and makes every other story verifiable, but the lifecycle works without reading it.

**Independent Test**: Take a payment through `pending → authorized → captured`, then read its history: three entries in order.

**Acceptance Scenarios**:

1. **Given** a payment that was created, authorized and captured, **When** the merchant reads its history, **Then** it lists `created`, `authorized` and `captured` in the order they happened, each with `fromStatus`, `toStatus` and `occurredAt`.
2. **Given** a failed payment, **When** the merchant reads its history, **Then** the `failed` entry carries the `failureCode`.
3. **Given** a long history, **When** the merchant reads it, **Then** it is paginated with a cursor, oldest first.
4. **Given** another merchant's payment, **When** the merchant reads its history, **Then** the answer is `404 RESOURCE_NOT_FOUND`.
5. **Given** a request that did not change the payment (rejected transition, provider outage), **When** the history is read, **Then** there is no entry for it.

---

### Edge Cases

- A transition is decided on the state the payment has *after* waiting for any concurrent change to it, never on a stale read.
- The provider answers after the time limit: the late answer is ignored for that request; the next confirmation gets the provider's recorded outcome.
- The provider authorizes but saving the new state fails: the next confirmation gets the same authorization from the provider (no second authorization) and saves it.
- A payment created before this feature (all are `pending`) can be confirmed normally.
- Payments in final states (`captured`, `failed`, `canceled`) can always be read and listed, with their history.
- Listing payments shows the current state of each one.
- The test payment method tokens are documented; an unknown token is a validation error, not a decline.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST support the states `pending`, `authorized`, `captured`, `failed` and `canceled`, and only these transitions: `pending → authorized` and `pending → failed` (confirm), `pending → canceled` (cancel), `authorized → captured` (capture), `authorized → canceled` (cancel).
- **FR-002**: Every state change MUST go through one place that holds the transition rules; any other transition MUST be rejected with `409 PAYMENT_INVALID_TRANSITION`, whose details name the current state and the requested action.
- **FR-003**: Confirming a payment MUST require a test payment method token from a documented list, and MUST NOT accept card numbers or any other card data.
- **FR-004**: The provider outcome MUST be determined by the token: success, decline (`card_declined`), insufficient funds (`insufficient_funds`), provider unavailable, and timeout. A decline MUST move the payment to `failed` with its `failureCode`.
- **FR-005**: When the provider is unavailable or does not answer within the time limit, the payment MUST stay in its current state and the answer MUST be `503 PROVIDER_UNAVAILABLE` with `Retry-After`.
- **FR-006**: Repeated provider calls for the same payment action MUST NOT produce a second effect at the provider: the provider MUST recognize the repeated attempt and return the original outcome.
- **FR-007**: The system MUST retry a failed provider call automatically a bounded number of times within the same request before answering `503`.
- **FR-008**: Capture MUST capture the full authorized amount. Cancel MUST ask the provider to void any authorization for the payment, both from `authorized` and from `pending` (an authorization may exist after a timed-out confirmation); the provider MUST answer "nothing to void" without error when there is none.
- **FR-009**: Concurrent requests on the same payment MUST be serialized so that exactly one transition happens per state; the others MUST see the resulting state.
- **FR-010**: Each payment MUST record, for each transition, the time it happened (`authorizedAt`, `capturedAt`, `failedAt`, `canceledAt`) and, when failed, its `failureCode`.
- **FR-011**: The system MUST record a history entry for the creation of a payment and for every state change, in the same atomic step as the change, with `type`, `fromStatus`, `toStatus`, `failureCode` when relevant, and `occurredAt`. Requests that change nothing MUST NOT add entries.
- **FR-012**: The merchant MUST be able to read a payment's history, oldest first, with cursor pagination.
- **FR-013**: Confirm, capture, cancel and history MUST be limited to the merchant's own payments; another merchant's payment MUST be answered exactly like an unknown id (`404 RESOURCE_NOT_FOUND`).
- **FR-014**: Confirm, capture and cancel MUST accept an optional `Idempotency-Key` with the behavior of feature 002.
- **FR-015**: New error codes MUST have messages in `en` and `pt-BR`.
- **FR-016**: Payments created before this feature MUST gain a `created` history entry, so every payment's history starts with its creation.
- **FR-017**: The payment MUST record the payment method that the provider used for its authorization attempt, as reported by the provider.
- **FR-018**: When the API cannot get a database connection or a lock in time, the answer MUST be `503 SERVICE_UNAVAILABLE` with `Retry-After`, never a `500`, and the payment MUST not change.

### Key Entities

- **Payment** (extended): gains `authorizedAt`, `capturedAt`, `failedAt`, `canceledAt`, `failureCode`, and the provider's reference for its authorization. Its `status` now takes all five states.
- **Payment event**: one entry in a payment's history: payment, type (`created`, `authorized`, `failed`, `captured`, `canceled`), from and to status, failure code, time.
- **Test payment method**: a token from a fixed, documented list that selects the simulated provider's behavior.
- **Provider operation** (simulated provider only): what the provider remembers about each action it performed (authorize, capture, void) for a payment, so a repeated call returns the same outcome.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-007**: Twice as many concurrent transitions as the database pool has connections (on different payments and on one payment) all receive a definite answer (`200`, `409` or `503`), never a `500`, and none waits longer than 15 seconds.
- **SC-001**: Under 20 concurrent captures of one authorized payment, exactly one succeeds and the provider records exactly one capture, in 100% of 20 repeated runs of the test.
- **SC-002**: A confirmation that timed out, followed by a second confirmation, results in exactly one authorization at the provider and a payment in `authorized`.
- **SC-003**: Every invalid transition among the 5 states × 3 actions is rejected with the same error code and leaves the payment and its history unchanged.
- **SC-004**: For every payment, its history replayed from `created` reproduces its current state.
- **SC-005**: A merchant can take a payment from creation to `captured` with three requests in under 2 seconds on the local stack.
- **SC-006**: No request can read, change or see the history of another merchant's payment.

## Assumptions

- The simulated provider runs inside the API process; its memory of operations is stored in the database so it survives restarts, as a real provider's would.
- The provider time limit, retry count and simulated latency are configuration with safe defaults; production values are not a product decision here.
- Domain events and webhooks for these transitions belong to features 004 and 005; refunds to feature 006.
- Authorization expiry, partial capture and capture of an amount below the authorization are out of scope (open questions).
- "Available" here means the merchant gets a definite answer; reconciliation with a real provider is out of scope because the provider is simulated.
