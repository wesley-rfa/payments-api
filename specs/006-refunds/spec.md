# Feature Specification: Refunds

**Feature Branch**: `006-refunds`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "Full and partial refunds of captured payments in the simulated payments API. A merchant refunds all or part of a captured payment, one or more times, and the total refunded can never exceed the captured amount, even when several refund requests for the same payment arrive at the same time. Each refund is its own resource with an id, amount, status and optional reason, is sent to the simulated provider (which can approve, decline, be unavailable or time out, like the other operations), and never refunds twice when the merchant retries with the same idempotency key or when the provider is retried. The payment shows how much was refunded and becomes fully refunded when nothing is left. Merchants can list a payment's refunds and read one. Every refund change produces domain events through the existing outbox, so the summary and the merchant's webhooks learn about it. Merchants only ever see their own refunds."

## Clarifications

### Session 2026-12-18

- Q: Does a partially refunded payment get its own state? → A: No. It stays `captured` and shows `refundedAmount`; it moves to `refunded` only when nothing is left to refund. This keeps the state machine small and matches how card networks report partial refunds.
- Q: What does the merchant get when the provider is unavailable or late? → A: `202` with the refund in `pending` (not `503` as for confirm and capture). A refund already reserved its amount and has an identity at the provider, so the system can finish it alone; making the merchant retry would only create a second request for the same money.
- Q: Does a `pending` refund count against the refundable amount? → A: Yes. Otherwise two refunds could both pass the check while the first one is still at the provider, and together exceed the captured amount.
- Q: Is the idempotency key required to create a refund? → A: Yes, like payment creation: both move money, and a lost answer without a key could only be retried by creating a second refund.
- Q: How are refund failures simulated without card data? → A: By the payment's test token, chosen at confirmation: three new tokens authorize and capture normally, and only change what happens to their refunds.
- Q: What happens to a refund whose provider never answers? → A: Automatic attempts with increasing waits. After the last one, a refund the provider answered "unavailable" becomes `failed` with `provider_unavailable` and its amount is released; a refund whose last attempt timed out stays `pending`, because the provider may have refunded it. Open question 21 asks whether a real platform should give up differently.
- Q: Are the reason list, the absence of a "partially refunded" state, the omitted amount meaning "everything left", and pending refunds not being cancelable product decisions? → A: Yes; they follow common card-platform practice and are recorded as defaults in open question 24.

## User Scenarios & Testing *(mandatory)*

Actors:

- **Merchant**: a business integrating through its own server with its secret API key (feature 001).
- **Provider**: the simulated payment provider of feature 003. It never moves real money; test payment method tokens choose its behavior.

### User Story 1 - Merchant refunds all or part of a captured payment (Priority: P1)

The merchant refunds a captured payment in full, or a part of it, one or more times, until nothing is left. Each refund is a resource the merchant can read, and the payment shows how much was refunded.

**Why this priority**: Refunds are the last step of a payment's life and the most common support request; without them the lifecycle is incomplete.

**Independent Test**: Capture a payment of 10.00, refund 3.00, read the payment with `refundedAmount` 300 and status `captured`; refund without an amount, receive a refund of 7.00, read the payment as `refunded` with `refundedAmount` 1000.

**Acceptance Scenarios**:

1. **Given** a captured payment, **When** the merchant refunds part of its amount, **Then** the answer is `201` with a refund in `succeeded`, and the payment's `refundedAmount` grows by that amount while its status stays `captured`.
2. **Given** a captured payment, **When** the merchant refunds without an amount, **Then** the refund is for everything not yet refunded, and the payment becomes `refunded` with `refundedAt` set.
3. **Given** refunds that together reach the captured amount, **When** the last one succeeds, **Then** the payment becomes `refunded`.
4. **Given** an amount above what is left to refund, **When** the merchant refunds, **Then** the answer is `409 REFUND_EXCEEDS_REFUNDABLE` naming the amount still refundable, and nothing changes.
5. **Given** a payment that is not `captured` (pending, authorized, failed, canceled or already refunded), **When** the merchant refunds it, **Then** the answer is `409 PAYMENT_INVALID_TRANSITION` naming the current state and the action `refund`, and nothing changes.
6. **Given** a zero, negative, fractional or non-numeric amount, or an unknown reason, **When** the merchant refunds, **Then** the answer is `400 VALIDATION_FAILED` and nothing changes.

---

### User Story 2 - Concurrent refunds never refund more than was captured (Priority: P1)

Several refund requests for the same payment may arrive at the same time (a double click, two support agents, a retry storm). The total refunded never exceeds the captured amount.

**Why this priority**: Refunding more than was charged loses real money; it is the core risk of this feature.

**Independent Test**: Capture a payment of 1.00 and send 20 refunds of 0.10 at the same time; exactly 10 succeed, the other 10 receive `409 REFUND_EXCEEDS_REFUNDABLE`, the payment is `refunded` with `refundedAmount` 100, and the provider recorded exactly 10 refunds.

**Acceptance Scenarios**:

1. **Given** a captured payment, **When** many refunds for it arrive at the same time, **Then** the sum of the refunds that succeed or are still pending never exceeds the captured amount, and every other request receives `409 REFUND_EXCEEDS_REFUNDABLE`.
2. **Given** a refund of the whole captured amount (given explicitly) and a partial refund of the same payment arriving at the same time, **When** both are processed, **Then** exactly one succeeds and the other receives `409`.

---

### User Story 3 - Retries never refund twice (Priority: P1)

The merchant may repeat a refund request because of a network error, and the API may repeat a provider call. Neither may produce a second refund.

**Why this priority**: A duplicated refund is the mirror image of a double charge.

**Independent Test**: Refund with an idempotency key, repeat the identical request and receive the same refund; repeat with the same key and a different amount and receive `422`. Refund a payment whose refunds time out at the provider, and see exactly one refund at the provider after the retries.

**Acceptance Scenarios**:

1. **Given** a refund created with an idempotency key, **When** the merchant repeats the same request with the same key, **Then** the original answer is replayed and no second refund exists.
2. **Given** a refund created with an idempotency key, **When** the merchant reuses the key with a different amount or reason, **Then** the answer is `422 IDEMPOTENCY_KEY_MISMATCH` and nothing changes.
3. **Given** a refund request without an idempotency key, **When** the merchant sends it, **Then** the answer is `400 IDEMPOTENCY_KEY_REQUIRED` (the key is required, as for payment creation).
4. **Given** the provider records a refund but its answer arrives too late, **When** the refund is attempted again, **Then** the provider returns the refund it recorded and no second refund is made.

---

### User Story 4 - Provider declines, outages and timeouts leave a clear, recoverable state (Priority: P1)

The provider may decline a refund, be unavailable, or answer too late. The merchant always gets a definite answer, refundable money is never lost, and a refund whose outcome is unknown is finished later without the merchant doing anything.

**Why this priority**: Refunds fail in real life; a refund stuck in an unknown state, or money held forever, is a support incident.

**Independent Test**: Refund a payment made with `pm_test_refund_declined` and receive a `failed` refund with `failureCode` `refund_declined` while the payment's refundable amount is unchanged. Refund a payment made with `pm_test_refund_timeout`, receive `202` with a `pending` refund, and read it a few seconds later as `succeeded`.

**Acceptance Scenarios**:

1. **Given** a payment whose refunds the provider declines, **When** the merchant refunds it, **Then** the answer is `201` with the refund in `failed`, `failureCode` `refund_declined` and `failedAt` set, and the amount becomes refundable again.
2. **Given** the provider is unavailable or does not answer in time, **When** the merchant refunds, **Then** the answer is `202` with the refund in `pending`; its amount stays reserved so no other refund can use it.
3. **Given** a `pending` refund, **When** the system tries it again later, **Then** it uses the same refund identity at the provider, and the refund ends in `succeeded` or `failed` as soon as the provider gives a definite answer.
4. **Given** a `pending` refund whose provider is unavailable on every attempt, **When** the last automatic attempt is answered "unavailable" (the provider did nothing), **Then** the refund becomes `failed` with `failureCode` `provider_unavailable` and its amount becomes refundable again.
5. **Given** a `pending` refund whose last attempt timed out (the provider may have refunded), **When** the attempts run out, **Then** the refund stays `pending`, keeps its amount reserved, and keeps being tried at the longest wait until the provider answers.
6. **Given** the provider answered but the API cannot save the outcome (the database is busy), **When** the request ends, **Then** the answer is `202` with the refund `pending`, never an error, and the refund is finished in the background.

---

### User Story 5 - Merchant lists and reads refunds (Priority: P2)

The merchant lists a payment's refunds and reads one refund by id, to answer customer questions and reconcile.

**Why this priority**: Visibility is needed to support customers, but refunds work without it.

**Independent Test**: Create two refunds on a payment, list them newest first with cursor pagination, and read each one by id; another merchant receives `404` for both.

**Acceptance Scenarios**:

1. **Given** a payment with refunds, **When** the merchant lists them, **Then** they are returned newest first with cursor pagination, each with id, payment id, amount, currency, status, reason, failure code and timestamps.
2. **Given** a refund id, **When** the merchant reads it, **Then** the answer is `200` with the refund.
3. **Given** another merchant's payment or refund id, or an unknown id, **When** the merchant lists or reads it, **Then** the answer is `404 RESOURCE_NOT_FOUND`, identical in both cases.

---

### User Story 6 - Events, summary and webhooks learn about refunds (Priority: P2)

Every refund change is published as a domain event, so the payment summary and the merchant's webhooks see refunds like any other payment change.

**Why this priority**: Merchants reconcile from webhooks; a refund that only exists in the API is invisible to their systems.

**Independent Test**: Register a webhook endpoint subscribed to everything, refund a captured payment, and receive `refund.created`, `refund.succeeded` and `payment.refunded`, each signed; read the summary and see the refunded amount.

**Acceptance Scenarios**:

1. **Given** a refund is created, succeeds or fails, **When** the change is saved, **Then** an event (`refund.created`, `refund.succeeded` or `refund.failed`) with the refund's full state is published, in the same atomic step as the change.
2. **Given** a refund succeeds, **When** the change is saved, **Then** a `payment.refunded` event with the payment's new state (including `refundedAmount` and status) is published, and the payment's history gains a `refunded` entry.
3. **Given** a webhook endpoint subscribed to `*` or to a refund event type, **When** refund events are published, **Then** the endpoint receives them like payment events.
4. **Given** refunds succeed, **When** the merchant reads the payment summary, **Then** each group shows its refunded amount, and fully refunded payments appear under `refunded`.

---

### Edge Cases

- A refund is decided on the payment's state and refunds *after* waiting for any concurrent change to the same payment, never on a stale read.
- A refund of the full remaining amount while another refund is `pending`: the pending amount is not refundable; the request receives `409` until that refund fails.
- A refund that fails releases its amount: a later refund can use it.
- A payment with a `pending` refund stays `captured` until the refund succeeds; it becomes `refunded` only when succeeded refunds reach the captured amount.
- The provider answers after the time limit: the late answer is ignored for that attempt; the next attempt gets the provider's recorded outcome.
- The provider refunds but saving the result fails: the next attempt gets the same refund from the provider and saves it.
- The process stops while a refund is `pending`: after a restart, the refund is attempted again and finished.
- Payments captured before this feature have `refundedAmount` 0 and can be refunded normally.
- A refund can only ever be for the payment's currency; the merchant does not send a currency.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The merchant MUST be able to refund a `captured` payment, fully or partially, one or more times. Any other payment state MUST be rejected with `409 PAYMENT_INVALID_TRANSITION` naming the current state and the action `refund`.
- **FR-002**: A refund request MAY include an amount (a positive integer in minor units) and a reason (`duplicate`, `fraudulent` or `requested_by_customer`). Without an amount, the refund MUST be for the whole refundable amount. The refund MUST use the payment's currency.
- **FR-003**: The refundable amount MUST be the captured amount minus the amounts of refunds that are `succeeded` or `pending`. A refund above it MUST be rejected with `409 REFUND_EXCEEDS_REFUNDABLE`, whose details include the refundable amount; with nothing refundable left, the payment is `refunded` and FR-001 applies.
- **FR-004**: Refund requests for the same payment MUST be serialized, so that under any concurrency the sum of `succeeded` and `pending` refunds never exceeds the captured amount.
- **FR-005**: Creating a refund MUST require an `Idempotency-Key` with the behavior of feature 002 (replay of the same request, `422 IDEMPOTENCY_KEY_MISMATCH` for a different one, waiting for a concurrent identical request).
- **FR-006**: Each refund MUST be sent to the provider with its own stable identity, so that repeated provider calls for it (by the API's automatic retries or by later attempts) never produce a second refund at the provider.
- **FR-007**: The provider outcome of a refund MUST be determined by the test payment method recorded on the payment: the existing successful tokens refund successfully; documented new tokens authorize and capture normally but make refunds be declined (`pm_test_refund_declined`), be unavailable (`pm_test_refund_unavailable`) or answer too late once (`pm_test_refund_timeout`).
- **FR-008**: A refund MUST have the status `pending`, `succeeded` or `failed`. A definite provider answer MUST finish it in the same request: `201` with `succeeded`, or `201` with `failed` and its `failureCode` (`refund_declined`). When the provider is unavailable or late after the bounded automatic retries of feature 003, the answer MUST be `202` with the refund `pending`.
- **FR-009**: The system MUST retry `pending` refunds automatically in the background, with increasing waits, until the provider gives a definite answer. After a bounded number of attempts, a refund whose attempts were all answered "unavailable" MUST become `failed` with `failureCode` `provider_unavailable` and its amount MUST become refundable again; a refund with any attempt that timed out MUST stay `pending` and keep being tried, because the provider may have refunded it.
- **FR-010**: A succeeded refund MUST add its amount to the payment's `refundedAmount`; when `refundedAmount` reaches the captured amount, the payment MUST move to `refunded` and record `refundedAt`. The transition `captured → refunded` MUST go through the same transition rules as the other states.
- **FR-011**: Each refund MUST record `createdAt`, and `succeededAt` or `failedAt` when it finishes.
- **FR-012**: The payment's history MUST gain a `refunded` entry for every succeeded refund, with the refund's amount and the payment's status before and after, in the same atomic step as the change. Replaying the history MUST reproduce the payment's status and `refundedAmount`.
- **FR-013**: Every refund change MUST publish a versioned domain event through the outbox of feature 004 in the same atomic step: `refund.created`, `refund.succeeded`, `refund.failed`, each carrying the full refund. A succeeded refund MUST also publish `payment.refunded` carrying the full payment.
- **FR-014**: Webhooks (feature 005) MUST deliver refund events: endpoints subscribed to `*` receive them, and `refund.created`, `refund.succeeded`, `refund.failed` and `payment.refunded` MUST be selectable event types.
- **FR-015**: The payment summary (feature 004) MUST show the refunded amount of each group, and fully refunded payments MUST be counted under `refunded`.
- **FR-016**: The merchant MUST be able to list a payment's refunds, newest first, with cursor pagination, and read a refund by id. The payment view MUST show `refundedAmount` and `refundedAt`.
- **FR-017**: Refunds MUST be limited to the merchant's own payments; another merchant's payment or refund MUST be answered exactly like an unknown id (`404 RESOURCE_NOT_FOUND`).
- **FR-018**: New error codes MUST have messages in `en` and `pt-BR`.
- **FR-019**: When the API cannot get a database connection or a lock in time before the refund is reserved, the answer MUST be `503 SERVICE_UNAVAILABLE` with `Retry-After`, never a `500`, and nothing MUST change. Once the refund is reserved, any later failure in the request MUST answer `202` with the refund `pending`, and the background attempts MUST finish it.

### Key Entities

- **Refund**: id, payment, merchant, amount (minor units), currency (the payment's), status (`pending`, `succeeded`, `failed`), reason, failure code, provider reference (internal), number of attempts and next attempt time (internal, while pending), `createdAt`, `succeededAt`, `failedAt`.
- **Payment** (extended): gains `refundedAmount` (sum of succeeded refunds), `refundedAt`, and the state `refunded`.
- **Payment event** (extended): gains the type `refunded`, with the refund's amount.
- **Test payment method** (extended): three tokens that choose the provider's refund behavior.
- **Provider operation** (extended): the simulated provider remembers each refund it performed, by refund identity, so a repeated call returns the same outcome.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Under 20 concurrent refunds of 10% of a captured payment, exactly 10 succeed and the other 10 are refused with `409` (nothing left to refund), the payment ends `refunded` with `refundedAmount` equal to the captured amount, and the provider records exactly 10 refunds, in 100% of 20 repeated runs of the test.
- **SC-002**: A refund whose first provider answer arrives too late ends `succeeded` with exactly one refund recorded at the provider, without any request from the merchant, within 10 seconds on the test settings.
- **SC-003**: A merchant can refund a captured payment and read the refunded payment with two requests in under 1 second on the local stack.
- **SC-004**: For every payment, its history replayed from `created` reproduces its status and `refundedAmount`.
- **SC-005**: Repeating a refund request with the same idempotency key 10 times, sequentially or at the same time, results in exactly one refund.
- **SC-006**: No request can read, list or create a refund on another merchant's payment or refund.
- **SC-007**: A merchant's webhook endpoint receives `refund.created`, `refund.succeeded` and `payment.refunded` for a refund, each with a valid signature.

## Assumptions

- Refunds are only possible on `captured` payments; partially captured payments do not exist (open question 12).
- The refund time window after capture, refund limits, merchant balance checks and fees are out of scope (open questions 22 and 23).
- A `pending` refund cannot be canceled by the merchant (open question 24).
- The bounded number of background attempts and their waits are configuration with safe defaults, like the webhook retries; giving up after them is a technical default, not a product rule (open question 21).
- The simulated provider keeps refunds in its own operation records in the database, like authorizations, captures and voids.
- Refund events reuse the envelope, outbox, relay and consumers of feature 004 and the delivery of feature 005 unchanged.
