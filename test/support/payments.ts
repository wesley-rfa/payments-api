import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { bearer } from './merchants.js';

export const PAYMENT_BODY = {
  amount: 1050,
  currency: 'BRL',
  description: 'Order 1001',
  metadata: { orderId: '1001' },
};

/** POST /v1/payments with a key (a random one unless given; `null` sends none). */
export const postPayment = (
  http: Server,
  apiKey: string,
  body: unknown = PAYMENT_BODY,
  idempotencyKey: string | null = randomUUID(),
) => {
  const req = request(http)
    .post('/v1/payments')
    .set('authorization', bearer(apiKey))
    .set('content-type', 'application/json');
  if (idempotencyKey !== null) req.set('idempotency-key', idempotencyKey);
  return req.send(typeof body === 'string' ? body : JSON.stringify(body));
};

export type PaymentAction = 'confirm' | 'capture' | 'cancel';

/** POST /v1/payments/:id/<action>; confirm sends `{ paymentMethod }`. */
export const paymentAction = (
  http: Server,
  apiKey: string,
  id: string,
  action: PaymentAction,
  body?: unknown,
  idempotencyKey?: string,
) => {
  const req = request(http)
    .post(`/v1/payments/${id}/${action}`)
    .set('authorization', bearer(apiKey));
  if (idempotencyKey !== undefined) req.set('idempotency-key', idempotencyKey);
  return body === undefined ? req.send() : req.send(body as object);
};

export const confirmWith = (
  http: Server,
  apiKey: string,
  id: string,
  paymentMethod: string,
  idempotencyKey?: string,
) =>
  paymentAction(http, apiKey, id, 'confirm', { paymentMethod }, idempotencyKey);

/** Creates a payment and returns its id. */
export async function createdPaymentId(
  http: Server,
  apiKey: string,
): Promise<string> {
  const res = await postPayment(http, apiKey);
  if (res.status !== 201) throw new Error(`payment not created: ${res.status}`);
  return (res.body as { id: string }).id;
}

/** POST /v1/payments/:id/refunds with a key (a random one unless given; `null` sends none). */
export const postRefund = (
  http: Server,
  apiKey: string,
  paymentId: string,
  body?: unknown,
  idempotencyKey: string | null = randomUUID(),
) => {
  const req = request(http)
    .post(`/v1/payments/${paymentId}/refunds`)
    .set('authorization', bearer(apiKey));
  if (idempotencyKey !== null) req.set('idempotency-key', idempotencyKey);
  return body === undefined ? req.send() : req.send(body as object);
};

/** Creates, confirms with `paymentMethod` and captures a payment; returns its id. */
export async function capturedPaymentId(
  http: Server,
  apiKey: string,
  paymentMethod = 'pm_test_success',
  body: unknown = PAYMENT_BODY,
): Promise<string> {
  const res = await postPayment(http, apiKey, body);
  if (res.status !== 201) throw new Error(`payment not created: ${res.status}`);
  const id = (res.body as { id: string }).id;
  const confirmed = await confirmWith(http, apiKey, id, paymentMethod);
  if (confirmed.status !== 200)
    throw new Error(`not confirmed: ${confirmed.status}`);
  const captured = await paymentAction(http, apiKey, id, 'capture');
  if (captured.status !== 200)
    throw new Error(`not captured: ${captured.status}`);
  return id;
}
