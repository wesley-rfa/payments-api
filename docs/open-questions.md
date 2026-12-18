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
