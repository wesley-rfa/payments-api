# Webhook request contract

Every attempt is an HTTP `POST` to the endpoint's URL.

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `User-Agent` | `payments-api-webhooks/1` |
| `Payments-Event-Id` | the event id (UUID); the same on every attempt and resend |
| `Payments-Event-Type` | for example `payment.captured` |
| `Payments-Delivery-Id` | the delivery id (UUID) |
| `Payments-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA-256>` |

The body is the event envelope of feature 004 ([payment-event.schema.json](../../004-outbox-and-domain-events/contracts/payment-event.schema.json)), byte for byte the same on every attempt.

The signature is `HMAC-SHA-256(secret, "<t>.<raw body>")` in lowercase hex, where `secret` is the full `whsec_…` string. `t` is the time of the attempt.

Answer any `2xx` within 5 seconds (connection to last byte) to acknowledge. Anything else, including redirects, is retried with growing, randomized delays: 10 attempts over about 4 to 8.5 hours.

## Verifying (Node.js)

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(rawBody, header, secret, toleranceSeconds = 300) {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=', 2)));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

Use the raw body as received, not a re-serialized object. Keep the event ids you processed: the same event can arrive more than once. Events of one payment can arrive out of order: use `sequence`.
