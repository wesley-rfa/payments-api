import { createHmac } from 'node:crypto';

/** Header names of a webhook request (contracts/webhook-signature.md). */
export const SIGNATURE_HEADER = 'Payments-Signature';
export const EVENT_ID_HEADER = 'Payments-Event-Id';
export const EVENT_TYPE_HEADER = 'Payments-Event-Type';
export const DELIVERY_ID_HEADER = 'Payments-Delivery-Id';
export const WEBHOOK_USER_AGENT = 'payments-api-webhooks/1';

/** HMAC-SHA-256 of "<t>.<body>" in lowercase hex (research R6). */
export const sign = (secret: string, timestamp: number, body: string): string =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

/** `t=<unix seconds>,v1=<signature>` for an attempt made at `now`. */
export function signatureHeader(
  secret: string,
  body: string,
  now: Date,
): string {
  const timestamp = Math.floor(now.getTime() / 1000);
  return `t=${timestamp},v1=${sign(secret, timestamp, body)}`;
}
