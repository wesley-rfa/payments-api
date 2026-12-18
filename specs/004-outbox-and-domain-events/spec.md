# Feature Specification: Transactional Outbox and Domain Events

**Feature Branch**: `004-outbox-and-domain-events`

**Created**: 2026-12-18

**Status**: Draft

**Input**: User description: "Every change to a payment produces a domain event that other parts of the system can react to. Events are never lost and never published for a change that did not happen: they are recorded together with the change and delivered to the message broker afterwards, even if the broker is down at that moment or the service stops right after the change. Delivery is at least once, so consumers must tolerate duplicates; an internal consumer keeps a per-merchant summary of payments by status to prove it. Messages that keep failing are set aside without blocking the others."

## Clarifications

### Session 2026-12-18

- Q: Which changes produce events? → A: The same ones that produce a history entry (feature 003): `payment.created`, `payment.authorized`, `payment.failed`, `payment.captured`, `payment.canceled`. Exactly one event per history entry, recorded in the same atomic step.
- Q: What does an event look like? → A: A versioned envelope: event id, type, schema version, time, merchant id, a per-payment sequence number, the previous status, and the payment as the API shows it. Event content is never translated (constitution V).
- Q: Are events delivered in order? → A: Not globally. Each event carries a per-payment sequence number (1 for `created`, then 2, 3…), so a consumer can tell an older event of a payment from a newer one. Consumers must not depend on arrival order.
- Q: Who consumes the events in this feature? → A: An internal consumer that keeps a per-merchant summary of payments (count and amount by status and currency), readable by the merchant. It exists to prove idempotent consumption; webhooks (feature 005) will be the second consumer.
- Q: What happens to an event a consumer cannot process? → A: It is retried a bounded number of times with growing delays, then moved to a dead-letter queue where an operator can inspect it. It never blocks the events behind it.
- Q: How fresh is the summary? → A: Eventually consistent: it reflects a change a few seconds after it, not in the same request.
- Q: How long are published events and processed-event records kept? → A: Technical retention of 7 days, longer than any redelivery window. This is not a business rule; long-term event history is an open question.

## User Scenarios & Testing *(mandatory)*

Actors:

- **Merchant**: a business integrating through its server with its secret API key (feature 001).
- **Consumer**: a part of the system that reacts to payment events (in this feature, the payment summary; later, webhooks).
- **Operator**: runs the service and inspects messages that could not be processed.

### User Story 1 - Every payment change produces exactly one event, even if the broker is down (Priority: P1)

When a payment is created or changes state, an event describing the change is recorded in the same atomic step as the change. A background relay then publishes it to the message broker. If the broker is unavailable, the change still succeeds and the event waits; it is published once the broker is back. If the change fails, no event exists.

**Why this priority**: Losing an event (a merchant never hears that a payment was captured) or publishing one for a change that was rolled back are the two failures the outbox exists to prevent.

**Independent Test**: Create and confirm payments with the broker stopped; the requests succeed; start the broker; every event arrives on the broker once.

**Acceptance Scenarios**:

1. **Given** the broker is up, **When** a payment is created and confirmed, **Then** `payment.created` and `payment.authorized` are published, each with the payment's state after the change and sequence numbers 1 and 2.
2. **Given** the broker is down, **When** payments are created and changed, **Then** the requests succeed and the events are published after the broker comes back, none missing.
3. **Given** a request that changes nothing (an invalid transition answered `409`, or a provider outage answered `503`), **When** the relay runs, **Then** no event exists for it. A change that is committed and then answered `409` (reconciliation with the provider, decision 045) records its event like any other change.
4. **Given** the service stops right after a change was saved and before its event was published, **When** the service starts again, **Then** the event is published.
5. **Given** two service instances run their relays at the same time, **When** events are waiting, **Then** each event is published by one of them, not both.

---

### User Story 2 - Consumers tolerate duplicates (Priority: P1)

Delivery is at least once: an event can arrive more than once (for example, when the relay stops after publishing but before recording it as published). A consumer records which events it has processed, in the same atomic step as its own effect, and ignores an event it has already processed.

**Why this priority**: Without it, a duplicate would double-count a payment or, in feature 005, send a webhook twice.

**Independent Test**: Deliver the same events to the summary consumer three times; the summary equals the one from a single delivery.

**Acceptance Scenarios**:

1. **Given** an event was processed, **When** it arrives again, **Then** it is acknowledged and changes nothing.
2. **Given** two copies of an event arrive at the same time, **When** both are processed concurrently, **Then** exactly one has an effect.
3. **Given** events of one payment arrive out of order, **When** all have been processed, **Then** the summary is the same as if they had arrived in order.

---

### User Story 3 - Merchant reads a summary of their payments (Priority: P2)

The merchant reads how many payments they have, and for how much, in each status and currency. The summary is built from events and may lag a few seconds behind.

**Why this priority**: It makes the event flow visible through the API, but nothing else depends on it.

**Independent Test**: Create, confirm and capture payments; within a few seconds the summary shows them in the right statuses with the right amounts.

**Acceptance Scenarios**:

1. **Given** a merchant with payments in several statuses and currencies, **When** they read the summary, **Then** it shows, per currency and status, the number of payments and the sum of their amounts.
2. **Given** a payment moves from `authorized` to `captured`, **When** the summary catches up, **Then** it counts the payment under `captured` and no longer under `authorized`.
3. **Given** two merchants, **When** each reads the summary, **Then** each sees only their own payments.
4. **Given** a merchant with no payments, **When** they read the summary, **Then** it is empty, not an error.

---

### User Story 4 - A failing message does not block the others (Priority: P2)

If the consumer cannot process an event (for example because of a bug or bad data), it retries a few times with growing delays and then moves the event to a dead-letter queue. Other events keep flowing.

**Why this priority**: One poison message must not stop every merchant's summary.

**Independent Test**: Make the consumer fail for one specific event; other events are processed; after the retries the failing event is in the dead-letter queue.

**Acceptance Scenarios**:

1. **Given** an event whose processing fails, **When** it has failed the maximum number of times, **Then** it is in the dead-letter queue with the reason, and it is not processed again on its own.
2. **Given** a failing event, **When** other events arrive, **Then** they are processed without waiting for it.
3. **Given** an event fails once and then succeeds, **When** it is retried, **Then** it is processed once and is not in the dead-letter queue.

### Edge Cases

- The relay publishes an event but stops before recording it as published: the event is published again later; consumers ignore the duplicate.
- The broker refuses or does not confirm a publication: the event stays unpublished and is tried again later, with growing delays, without blocking newer events.
- The database is busy when the relay runs: the relay waits for its next round; requests are unaffected.
- An event's merchant or payment no longer matches anything the consumer knows (impossible today, possible after data clean-up): the consumer fails it to the dead-letter queue instead of guessing.
- Payments that existed before this feature have history but no events: no events are created for them retroactively. Such a payment enters the summary with its first new event (for example its capture), carrying its current state; until then it is not counted. Rebuilding the summary from history is out of scope (open question 16).
- Shutdown: the relay finishes the batch it is publishing and stops; consumers stop taking new messages and finish the one in hand.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every payment creation and state change MUST record exactly one domain event in the same atomic step as the change and its history entry; a change that does not happen MUST NOT record an event.
- **FR-002**: An event MUST contain: a unique id, a type (`payment.created`, `payment.authorized`, `payment.failed`, `payment.captured`, `payment.canceled`), a schema version, the time of the change, the merchant id, the payment id, a per-payment sequence number starting at 1, the previous status (none for `payment.created`), and the payment as the API represents it. Its content MUST NOT be translated.
- **FR-003**: A relay MUST publish recorded events to the message broker, durably, and mark each as published only after the broker confirms it.
- **FR-004**: When the broker is unavailable or does not confirm, the event MUST stay unpublished and be tried again later with growing delays, without blocking other events; payment requests MUST keep working.
- **FR-005**: Several service instances MUST be able to run the relay at the same time without publishing the same event from two instances in the same round.
- **FR-006**: Delivery MUST be at least once. The message MUST carry the event id so consumers can detect duplicates.
- **FR-007**: A consumer MUST record each processed event id in the same atomic step as its effect, and MUST acknowledge an already-processed event without repeating its effect, including when two copies are processed concurrently.
- **FR-008**: A consumer failure MUST be retried a bounded number of times with growing delays; after the last attempt, the message MUST go to a dead-letter queue with the failure reason, and MUST NOT block other messages.
- **FR-009**: The merchant MUST be able to read a summary of their own payments: for each currency and status, the number of payments and the total amount, built from events.
- **FR-010**: The summary MUST NOT depend on the order in which a payment's events arrive.
- **FR-011**: Published events and processed-event records MUST be removed after a technical retention period (7 days); unpublished events MUST never be removed.
- **FR-012**: On shutdown, the relay and the consumers MUST stop taking new work and finish or abandon the work in hand within the shutdown time limit; abandoned work MUST be retried later, never lost.
- **FR-013**: A published message MUST carry the request id of the change that produced it, so a change can be followed from the HTTP request to every consumer's logs.
- **FR-014**: An event MUST NOT be marked published when the broker accepted it but no queue received it.
- **FR-015**: A temporary database outage MUST delay consumption, not use up a message's attempts.

### Key Entities

- **Domain event (outbox entry)**: id, type, schema version, merchant, payment, sequence, payload, when it happened, whether and when it was published, how many publication attempts failed, when to try next.
- **Processed event (inbox entry)**: which consumer processed which event, and when.
- **Payment summary**: per merchant, currency and status: number of payments and total amount, computed from the consumer's own record of each payment's latest known state.
- **Dead-lettered message**: an event a consumer gave up on, with the reason and the number of attempts (kept in the broker).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For every payment change, exactly one event exists, with the same type and sequence as its history entry; for every request that changes nothing, none.
- **SC-002**: With the broker stopped while 100 payment changes are made, all 100 events are published within 10 seconds after the broker returns, none missing.
- **SC-003**: On the local stack, events are published within 2 seconds of the change (95th percentile).
- **SC-004**: If the service is killed after a change is saved and before its event is published, the event is published after a restart.
- **SC-005**: Delivering every event three times produces the same summary as delivering it once.
- **SC-006**: Two relays publishing 1,000 waiting events at the same time mark each event published exactly once.
- **SC-007**: A message that always fails ends in the dead-letter queue after the maximum number of attempts, while at least 100 other events are processed meanwhile.
- **SC-008**: No merchant can see another merchant's figures in the summary.
- **SC-009**: The summary never shows a negative count or amount, whatever the order of arrival.

## Assumptions

- The message broker is the one already in the stack (feature 000). Topology (exchange, queues, dead-letter queue) is created by the service on start and after reconnecting.
- Events of payments created before this feature are not generated retroactively.
- The summary is a demonstration read model, not an accounting ledger; refunds (feature 006) will add their own events.
- The retry count, delays and retention period are technical settings with safe defaults.
- Webhook delivery to merchants is feature 005; it will consume the same events.
