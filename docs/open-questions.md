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
