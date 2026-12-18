# Feature Specification: Merchant Webhooks with Retries

**Feature Branch**: `005-merchant-webhooks-with-retries`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "Merchants register HTTPS endpoints and receive every payment event there as a signed webhook, so their systems learn about payments without polling. Each request is signed with a per-endpoint secret (HMAC) so the merchant can prove it came from the platform and was not altered or replayed. A delivery that fails is retried with exponential backoff; after the last attempt it is set aside as dead, visible to the merchant, who can send it again. Merchants can list, disable and delete their endpoints, rotate the secret, and see the delivery history."

## Clarifications

### Session 2026-12-18

- Q: Which events are delivered? → A: The payment events of feature 004 (`payment.created`, `payment.authorized`, `payment.failed`, `payment.captured`, `payment.canceled`). An endpoint subscribes to a chosen subset, or to all events (`*`), which also includes event types added later (refunds in feature 006). Only events that happened after the endpoint was registered are delivered.
- Q: What is sent? → A: The event envelope of feature 004, unchanged and untranslated (constitution V), as a JSON POST. Headers carry the event id, the event type, the delivery id and the signature.
- Q: How is a webhook signed? → A: A per-endpoint secret signs the timestamp and the exact body (HMAC-SHA-256). The signature header carries the timestamp and the signature, so the merchant can reject old or altered requests. The secret is shown once, on creation and on rotation.
- Q: When is a delivery successful? → A: When the endpoint answers any 2xx status within the time limit. Any other status, a redirect, a timeout or a connection error is a failed attempt.
- Q: How are failures retried? → A: With exponential backoff over several hours, a fixed maximum number of attempts, then the delivery is marked dead. The schedule is a technical setting.
- Q: What is the dead-letter queue for webhooks? → A: The set of dead deliveries. The merchant sees them in the delivery history and can ask for one to be sent again, which starts a new series of attempts.
- Q: What happens when the secret is rotated? → A: The new secret replaces the old one at once, as with API keys (decision 025). A grace period with both secrets is an open question.
- Q: Which URLs are accepted? → A: HTTPS only, and never an address inside a private network (to prevent server-side request forgery). Local development and tests may allow plain HTTP and a list of named private hosts through two settings that are refused in production and off by default.
- Q: What happens to pending deliveries when an endpoint is changed? → A: Each attempt uses the endpoint's URL and secret at the time of the attempt. Changing the subscribed event types affects only events that happen afterwards; deliveries already created are still sent. An attempt already in flight during a rotation finishes with the secret it started with.
- Q: What happens to events while an endpoint is disabled? → A: No deliveries are created for them; they are not sent when the endpoint is enabled again. Pending deliveries created before the endpoint was disabled are paused and resume when it is enabled (open question 20 asks whether merchants want the missed events).

## User Scenarios & Testing *(mandatory)*

Actors:

- **Merchant**: integrates through its server with its secret API key (feature 001) and runs an HTTPS endpoint that receives webhooks.
- **Platform**: sends the webhooks.

### User Story 1 - Merchant registers an endpoint and receives signed events (Priority: P1)

A merchant registers an HTTPS URL. The answer includes the endpoint's signing secret, shown only this time. From then on, each payment event of that merchant is sent to the URL as a signed POST. The merchant checks the signature with the secret and accepts the event.

**Why this priority**: It is the feature: without it the merchant must poll for payment changes.

**Independent Test**: Register a local receiver, create and confirm a payment, and check that the receiver got `payment.created` and `payment.authorized` with valid signatures.

**Acceptance Scenarios**:

1. **Given** a merchant with no endpoints, **When** they register `https://shop.example/webhooks`, **Then** the answer is `201` with the endpoint id, URL, subscribed event types (`["*"]` by default), status `enabled` and a secret starting with `whsec_`, which is never shown again, not even in an idempotent replay of the same request (`secret: null`).
2. **Given** an enabled endpoint, **When** a payment of that merchant is created, **Then** the endpoint receives one POST whose body is the `payment.created` event and whose signature is valid for the endpoint's secret.
3. **Given** an endpoint subscribed only to `payment.captured`, **When** a payment is created, confirmed and captured, **Then** the endpoint receives only the `payment.captured` event.
4. **Given** two merchants with endpoints, **When** merchant A's payment changes, **Then** only merchant A's endpoints receive it.
5. **Given** a URL that is not HTTPS, is malformed, or points to a private network address, **When** a merchant registers it, **Then** the answer is `422` and nothing is registered.

---

### User Story 2 - Failed deliveries are retried, then set aside (Priority: P1)

If the merchant's endpoint is down, slow or answers an error, the platform tries again later, waiting longer each time. After the maximum number of attempts the delivery is marked dead, and other deliveries are not held back.

**Why this priority**: Merchant endpoints fail often (deploys, outages). Without retries, events are lost for the merchant.

**Independent Test**: Point an endpoint to a receiver that fails twice and then succeeds; the event is delivered on the third attempt with the same event id. Point another to a receiver that always fails; the delivery ends dead after the maximum attempts.

**Acceptance Scenarios**:

1. **Given** an endpoint that answers `500` twice and then `200`, **When** an event is delivered, **Then** it succeeds on the third attempt, with growing delays between attempts, and the same event id and body each time.
2. **Given** an endpoint that never answers within the time limit, **When** an event is delivered, **Then** each attempt is cut at the limit and counted as failed.
3. **Given** an endpoint that always fails, **When** the maximum number of attempts is reached, **Then** the delivery is dead, records the last status or error, and is not tried again.
4. **Given** one endpoint that always fails, **When** other endpoints receive events at the same time, **Then** their deliveries are not delayed by it.
5. **Given** an endpoint answers with a redirect, **When** an event is delivered, **Then** the redirect is not followed and the attempt counts as failed.

---

### User Story 3 - Merchant inspects deliveries and resends a dead one (Priority: P2)

The merchant lists the deliveries of an endpoint, newest first, with status, attempts and the last result, and can ask the platform to send a dead or delivered delivery again.

**Why this priority**: After fixing their endpoint, the merchant needs the events they missed.

**Independent Test**: Let a delivery die, fix the receiver, resend it, and see it delivered.

**Acceptance Scenarios**:

1. **Given** an endpoint with deliveries, **When** the merchant lists them, **Then** they get the deliveries of that endpoint only, newest first, with cursor pagination.
2. **Given** a dead or delivered delivery, **When** the merchant asks to resend it, **Then** the answer is `202`, its attempts start again, and the event is delivered once the endpoint answers `2xx`.
3. **Given** a delivery that is still pending, **When** the merchant asks to resend it, **Then** the answer is `409` and nothing changes.
4. **Given** a delivery or endpoint of another merchant, or of a deleted endpoint, **When** the merchant reads or resends it, **Then** the answer is `404`.

---

### User Story 4 - Merchant manages endpoints and secrets (Priority: P2)

The merchant lists their endpoints, changes their URL, subscribed events or status (enabled or disabled), rotates the secret and deletes an endpoint.

**Why this priority**: Endpoints change with the merchant's infrastructure, and a leaked secret must be replaceable.

**Independent Test**: Rotate a secret and check that the next webhook is signed with the new secret only; disable an endpoint and check that nothing more is sent to it.

**Acceptance Scenarios**:

1. **Given** an endpoint, **When** the merchant rotates its secret, **Then** the answer shows the new secret once, and every request sent afterwards is signed with it.
2. **Given** an endpoint, **When** the merchant disables it, **Then** no new deliveries are created for it, and its pending deliveries are not sent while it is disabled. Enabling it again resumes the pending ones.
3. **Given** an endpoint, **When** the merchant deletes it, **Then** it no longer appears, nothing more is sent to it, and its pending deliveries are canceled.
4. **Given** the merchant's list of endpoints, **When** they read it, **Then** they never see a secret.
5. **Given** a merchant with the maximum number of endpoints, **When** they register another, **Then** the answer is `409` and nothing is registered, even when two registrations arrive at the same time.
6. **Given** an endpoint, **When** the merchant changes its URL to one that is not allowed, **Then** the answer is `422` and the endpoint is unchanged.

### Edge Cases

- The same event reaches the dispatcher twice (at-least-once delivery from feature 004): only one delivery per endpoint and event is created.
- The merchant's endpoint receives the same event twice (for example, the platform stopped after the endpoint answered but before recording it): the event id is the same, and merchants are told to deduplicate on it.
- Events of one payment may arrive out of order (retries); each carries its sequence number.
- An endpoint is disabled or deleted while one of its deliveries is being sent: that attempt finishes; no further attempts are made.
- The service stops while deliveries are being sent: unfinished attempts are tried again later; none is lost.
- A host name that resolves to a private address at delivery time (DNS rebinding), or an IP address that became blocked after registration: the attempt fails without connecting.
- An endpoint is deleted while an event for it is being dispatched: no delivery for it stays pending.
- A receiver that answers very slowly, byte by byte: the attempt is cut at the overall time limit.
- The endpoint answers with a very large body: only the status is kept; the body is not stored.
- A payment created before an endpoint was registered changes state afterwards: that later event is delivered.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: A merchant MUST be able to register an endpoint with an HTTPS URL and optionally a list of event types (default: all payment events). The answer MUST show a newly generated signing secret once.
- **FR-002**: The platform MUST reject URLs, on registration and on update, that are not absolute HTTPS URLs, carry credentials or a fragment, are longer than 2,048 characters, or point to loopback, private, link-local or otherwise reserved addresses, and MUST check the address again at every attempt. Outside production, settings MAY allow HTTP and named private hosts.
- **FR-003**: For every payment event of a merchant, the platform MUST create exactly one delivery per enabled endpoint of that merchant that existed when the event happened and is subscribed to its type, even if the event is received more than once.
- **FR-004**: Each attempt MUST be an HTTP POST of the event as JSON, with headers for the event id, event type, delivery id, and a signature `t=<unix seconds>,v1=<hex HMAC-SHA-256 of "<t>.<body>">` computed with the endpoint's secret.
- **FR-005**: An attempt MUST succeed only on a 2xx answer within an overall time limit (connection, headers and body together). Redirects MUST NOT be followed. Any other result MUST be recorded (status code or error) and retried.
- **FR-006**: Failed attempts MUST be retried with exponential backoff and jitter, up to a maximum number of attempts; then the delivery MUST be marked dead.
- **FR-007**: A slow or failing endpoint MUST NOT delay deliveries to other endpoints beyond the worker's concurrency limit.
- **FR-008**: Deliveries MUST survive restarts: an attempt cut short by a stop MUST be tried again.
- **FR-009**: Several service instances MUST be able to send deliveries at the same time without sending the same attempt twice, and a late result from an attempt whose claim expired MUST NOT overwrite a newer one. At most a fixed number of attempts per endpoint MUST be in flight across all instances.
- **FR-010**: The merchant MUST be able to list their endpoints, read one, update its URL, event types and status, rotate its secret and delete it. Secrets MUST NOT appear in any answer other than creation and rotation.
- **FR-011**: The merchant MUST be able to list the deliveries of an endpoint (newest first, cursor pagination) with event id, event type, status, number of attempts, next attempt time, last status code or error, and timestamps.
- **FR-012**: The merchant MUST be able to resend a dead or delivered delivery of an existing endpoint; resending a pending one MUST answer `409`.
- **FR-013**: Disabling an endpoint MUST stop new deliveries and pause pending ones; deleting it MUST cancel its pending deliveries.
- **FR-014**: A merchant MUST NOT be able to see, change or resend another merchant's endpoints or deliveries (answer `404`).
- **FR-015**: Secrets MUST be stored encrypted, never in plain text (including stored idempotent responses and logs), and wiped when the endpoint is deleted. Logs MUST name the endpoint by id, never by URL.
- **FR-016**: A merchant MUST NOT have more than a technical maximum of endpoints (10).
- **FR-017**: All write endpoints MUST accept an `Idempotency-Key` (feature 002). Errors MUST use Problem Details with stable codes and translated messages (feature 000).
- **FR-018**: Each attempt MUST be logged (without the URL or the secret) with the delivery id, event id, endpoint id, attempt number, result and duration, and the request id of the original change.
- **FR-019**: Finished deliveries (delivered, dead or canceled) MUST be removed after a technical retention period (30 days).

### Key Entities

- **Webhook endpoint**: belongs to a merchant; URL, subscribed event types, status (enabled or disabled), encrypted secret, creation and update times.
- **Webhook delivery**: one event for one endpoint; status (pending, delivered, dead, canceled), attempts made, next attempt time, last status code or error, the event content to send, timestamps.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: With a healthy endpoint, 95% of events are received within 5 seconds of the payment change on the local stack (the attempt time limit is 5 seconds; see SC-005).
- **SC-002**: Every received webhook carries a signature that verifies with the endpoint's current secret, and verification fails if one byte of the body or the timestamp changes.
- **SC-003**: Delivering the same event three times to the dispatcher creates one delivery per endpoint.
- **SC-004**: An endpoint that fails twice and then succeeds receives the event on the third attempt; an endpoint that always fails ends with a dead delivery after exactly the maximum number of attempts.
- **SC-005**: While one endpoint times out on every attempt with a steady flow of events, another endpoint of the same or another merchant still receives its events within SC-001's limit.
- **SC-009**: A stored idempotent response never contains a webhook secret.
- **SC-006**: No merchant can read, change or resend another merchant's endpoints or deliveries.
- **SC-007**: No URL that resolves to a loopback, private or link-local address is ever called when the private-address setting is off.
- **SC-008**: A delivery being attempted when the service is killed is delivered after a restart.

## Assumptions

- The events, their envelope and their at-least-once delivery come from feature 004; the dispatcher is a second consumer of the same exchange.
- Merchants deduplicate on the event id and order by the sequence number, as documented.
- The retry schedule, maximum attempts, time limit, concurrency and retention are technical settings with safe defaults.
- Automatically disabling an endpoint that keeps failing, a secret rotation grace period, per-merchant endpoint limits other than the technical one, and replaying events missed while disabled are product questions (open questions 17–20).
- Any port is accepted in an endpoint URL; the address check is what protects internal services.
- Webhook events for refunds come with feature 006.
