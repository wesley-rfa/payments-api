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
