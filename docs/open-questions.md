# Open questions

Product or ownership questions the agent must not decide alone. Add the answer and the date when resolved.

---

## 1. Online demo deployment

- **Question:** Should the API have a public demo (e.g. Fly.io or Render) linked in the README?
- **Why it matters:** Recruiters rarely clone repos; a live Swagger page has strong impact.
- **Blocker:** Needs a personal account, a deploy and possibly costs. Owner decision.
- **Suggestion:** Decide after feature 007; would become feature `009-public-demo`.
- **Status:** open

## 2. Translate webhook payloads?

- **Question:** Should webhook payloads sent to merchants contain translated text?
- **Suggestion:** No. Webhooks are machine-to-machine contracts: stable codes only, no `detail` in the merchant's language.
- **Status:** open

## 3. Supported languages

- **Question:** Are `en` (default) and `pt-BR` enough, or add `es` (useful for LATAM-facing roles)?
- **Status:** open

## 4. Grace period when rotating an API key

- **Question:** Should a rotated key keep working for a while (e.g. 24 hours, as some providers allow) so merchants can deploy the new key without downtime?
- **Current behavior (001):** The old key stops working immediately; merchants can avoid downtime by creating a second key, deploying it, then revoking the first.
- **Status:** open

## 5. Limit on active API keys per merchant

- **Question:** Should a merchant have a maximum number of active keys?
- **Current behavior (001):** No limit. Because the rate limit is per key, a merchant with N keys gets N times the request quota. A cap on keys, or a second limit per merchant, would close that.
- **Status:** open

## 6. Merchant self-service sign-up

- **Question:** Should merchants be able to sign up and get keys without the operator (with email verification)?
- **Current behavior (001):** Only the operator creates merchants, with the operator key.
- **Status:** open

## 7. Recovering a merchant that lost every key secret

- **Question:** If a merchant loses all of its key secrets, how does it regain access? Should the operator be able to issue a key for an existing merchant?
- **Current behavior (001):** No recovery path; the merchant cannot revoke its last key through the API, but if every secret is lost a new key can only be created by someone with database access.
- **Status:** open

## 8. Valid keys from a blocked address

- **Question:** When one client address has failed authentication too often, should a valid key sent from that address still be accepted?
- **Current behavior (001):** No. The address is blocked for the rest of the minute, whatever the key, so the limit cannot be bypassed by mixing in a valid key. Behind a shared network (NAT), one misbehaving client can therefore block others at the same address for up to a minute.
- **Status:** open

## 9. Accepted currencies and amount limits

- **Question:** Which currencies should payments accept, and are there minimum or maximum amounts per currency (some providers require at least 0.50)?
- **Current behavior (002):** `BRL`, `USD`, `EUR` (two decimal places), any amount from 1 minor unit up to a technical bound of 999,999,999,999.
- **Status:** open

## 10. Replaying responses that contain a secret

- **Question:** A client whose key creation or rotation timed out retries with the same idempotency key. The replay cannot contain the new secret, because only hashes of keys are stored. Is that acceptable, or should the platform keep the secret (encrypted, for a short time) so the retry can deliver it?
- **Current behavior (002):** The replay returns the new key's id and hint with `key: null`. The client can rotate or create a key again. A client that rotated the very key it authenticates with and lost the answer is locked out (see question 7).
- **Status:** open

## 11. Payment description, metadata and retention limits

- **Question:** Are these limits right for merchants: description up to 255 characters; metadata up to 20 keys, keys up to 40 and values up to 500 characters; replays remembered for 24 hours?
- **Current behavior (002):** These are technical bounds chosen to keep rows small (decisions in `docs/decisions.md`), not business rules.
- **Status:** open

## 12. Partial capture

- **Question:** Should a merchant be able to capture less than the authorized amount (for example when an item is out of stock), releasing the rest?
- **Current behavior (003):** Capture always takes the full authorized amount.
- **Status:** open

## 13. Authorization expiry

- **Question:** Should an authorization that is never captured expire (card networks usually release holds after about 7 days), and should the platform cancel it automatically?
- **Current behavior (003):** An authorized payment stays `authorized` until the merchant captures or cancels it.
- **Status:** open

## 14. Retrying a failed payment

- **Question:** After a decline (`failed`), should the merchant be able to confirm the same payment again with another payment method, or must it create a new payment?
- **Current behavior (003):** `failed` is final; the merchant creates a new payment.
- **Status:** open

## 15. Payment summary as a product feature

- **Context:** Feature 004 adds `GET /v1/payment-summary` (count and amount per status and currency), built from events, to prove idempotent consumption.
- **Question:** Do merchants want this as a product feature (with date ranges, time zones, refunds), or is it only a technical demonstration?
- **Default until answered:** A simple, eventually consistent read model without date filters.
- **Status:** open

## 16. Long-term event history and rebuilding read models

- **Context:** Published events are deleted after 7 days. Payments created before feature 004 have no events, so the summary counts each of them only after its next change (for example a capture), and never counts one that does not change again.
- **Question:** Should events be kept longer (an events API, audits), and should read models be rebuildable from payment history?
- **Default until answered:** 7-day technical retention; no retroactive events; no rebuild.
- **Status:** open

## 17. Automatically disabling a failing webhook endpoint

- **Context:** Feature 005 retries each delivery for hours and then marks it dead, but an endpoint that is gone for good keeps receiving new deliveries that will all die.
- **Question:** Should an endpoint be disabled automatically (for example after several days of only dead deliveries), and should the merchant be told by email?
- **Default until answered:** Never disabled automatically; dead deliveries are visible in the delivery history.
- **Status:** open

## 18. Grace period when rotating a webhook secret

- **Context:** Rotating a webhook secret replaces it at once (like API keys, decision 025), so a merchant that deploys the new secret a minute later rejects webhooks for that minute (they are retried).
- **Question:** Should both secrets sign webhooks for a period after rotation (two `v1` signatures in the header), and for how long?
- **Default until answered:** Immediate replacement; retries cover the gap.
- **Status:** open

## 19. Webhook endpoint limits and delivery history retention

- **Context:** Feature 005 allows at most 10 endpoints per merchant and keeps finished deliveries for 30 days, both as technical limits.
- **Question:** Do merchants need more endpoints, plan-based limits, or a longer delivery history?
- **Default until answered:** 10 endpoints, 30 days.
- **Status:** open

## 20. Events missed while a webhook endpoint is disabled

- **Context:** Feature 005 creates no deliveries for an endpoint while it is disabled; enabling it again does not send the events that happened in between.
- **Question:** Should merchants be able to replay the events of a period (for example "since I disabled it"), as some providers allow?
- **Default until answered:** Missed events are not sent; merchants can read payments through the API.
- **Status:** open

## 21. Giving up on a refund the provider never answers

- **Context:** Feature 006 retries a `pending` refund in the background and, after the last attempt, marks it `failed` with `provider_unavailable` and releases its amount. With a real provider, "no answer" does not prove that no money moved.
- **Question:** Should a refund the provider never answered stay `pending` for manual reconciliation (and keep its amount reserved) instead of failing? How many attempts, over how long?
- **Default until answered:** 8 attempts over about 1 to 2 hours by default (configuration), then `failed`.
- **Status:** open

## 22. Refund window and limits

- **Question:** Is there a time limit for refunding after capture (card networks usually allow about 180 days), a minimum refund amount, or a maximum number of refunds per payment?
- **Default until answered:** No limits besides the captured amount.
- **Status:** open

## 23. Refund fees and merchant balance

- **Question:** Does a refund need enough merchant balance, and does the platform keep or return its processing fee on refunds?
- **Default until answered:** Out of scope: the API has no balances or fees.
- **Status:** open

## 24. Refund details

- **Context:** Feature 006 follows common card-platform practice for details the product has not decided.
- **Question:** Are these the right rules? (a) Reasons are `duplicate`, `fraudulent`, `requested_by_customer`. (b) A partially refunded payment stays `captured` with `refundedAmount`, with no separate "partially refunded" state. (c) A refund without an amount refunds everything left. (d) A `pending` refund cannot be canceled by the merchant.
- **Default until answered:** all four as described.
- **Status:** open
