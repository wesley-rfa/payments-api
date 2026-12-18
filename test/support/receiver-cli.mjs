#!/usr/bin/env node
// A webhook receiver for manual tests (quickstart of feature 005).
//
//   node test/support/receiver-cli.mjs [port]
//
// Prints one JSON line per request. RECEIVER_STATUS sets the answer (default
// 200). With WEBHOOK_SECRET set, it checks the signature exactly as
// specs/005-merchant-webhooks-with-retries/contracts/webhook-signature.md shows.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 4000);
const status = Number(process.env.RECEIVER_STATUS ?? 200);
const secret = process.env.WEBHOOK_SECRET;

function verify(rawBody, header, key, toleranceSeconds = 300) {
  const parts = Object.fromEntries(
    header.split(',').map((p) => p.split('=', 2)),
  );
  const t = Number(parts.t);
  if (
    !Number.isInteger(t) ||
    Math.abs(Date.now() / 1000 - t) > toleranceSeconds
  )
    return false;
  const expected = createHmac('sha256', key).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks).toString();
    const signature = req.headers['payments-signature'] ?? '';
    let event = null;
    try {
      event = JSON.parse(rawBody);
    } catch {
      // not JSON: printed as is
    }
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        path: req.url,
        eventId: req.headers['payments-event-id'],
        eventType: req.headers['payments-event-type'],
        deliveryId: req.headers['payments-delivery-id'],
        signatureValid: secret
          ? verify(rawBody, signature, secret)
          : 'set WEBHOOK_SECRET to check',
        answeredWith: status,
        event: event ?? rawBody,
      }),
    );
    res.writeHead(status).end();
  });
}).listen(port, () =>
  console.log(`Webhook receiver on port ${port}, answering ${status}`),
);
