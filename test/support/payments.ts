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
