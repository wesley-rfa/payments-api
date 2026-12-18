import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toEnvelope } from '../../../shared/events/event-envelope.js';
import { NOT_YET_PROCESSED, type Payment } from './payment.js';
import {
  buildPaymentEventRecord,
  PAYMENT_DOMAIN_EVENT_TYPES,
} from './payment-domain-event.js';
import { toPaymentSnapshot } from './payment-snapshot.js';

const schema = JSON.parse(
  readFileSync(
    join(
      import.meta.dirname,
      '../../../../specs/004-outbox-and-domain-events/contracts/payment-event.schema.json',
    ),
    'utf8',
  ),
) as {
  required: string[];
  properties: {
    type: { enum: string[] };
    data: { properties: { payment: { required: string[] } } };
  };
};

const at = new Date('2026-12-18T10:00:00.000Z');
const payment: Payment = {
  id: '0193e3a0-0000-7000-8000-000000000001',
  merchantId: '0193e3a0-0000-7000-8000-0000000000aa',
  amount: 1999,
  currency: 'BRL',
  status: 'captured',
  description: 'Order 42',
  metadata: { order: '42' },
  idempotencyKey: 'secret-key',
  ...NOT_YET_PROCESSED,
  paymentMethod: 'pm_test_success',
  providerReference: 'prov-ref',
  authorizedAt: at,
  capturedAt: at,
  createdAt: at,
  updatedAt: at,
};

describe('buildPaymentEventRecord', () => {
  const record = buildPaymentEventRecord(
    payment,
    { type: 'captured', fromStatus: 'authorized', occurredAt: at },
    3,
  );

  it('mirrors the history entry: type, time and sequence', () => {
    expect(record).toMatchObject({
      type: 'payment.captured',
      schemaVersion: 1,
      aggregateType: 'payment',
      aggregateId: payment.id,
      merchantId: payment.merchantId,
      sequence: 3,
      occurredAt: at,
    });
  });

  it('carries the previous status and the payment after the change', () => {
    expect(record.payload).toEqual({
      paymentId: payment.id,
      previousStatus: 'authorized',
      data: { payment: toPaymentSnapshot(payment) },
    });
  });

  it('never carries internal fields', () => {
    const text = JSON.stringify(record.payload);
    expect(text).not.toContain('secret-key');
    expect(text).not.toContain('prov-ref');
  });

  it('has no previous status for payment.created', () => {
    const created = buildPaymentEventRecord(
      { ...payment, status: 'pending' },
      { type: 'created', fromStatus: null, occurredAt: at },
      1,
    );
    expect(created.type).toBe('payment.created');
    expect(created.payload.previousStatus).toBeNull();
  });

  it('publishes an envelope with every field the contract requires', () => {
    const envelope = toEnvelope({
      ...record,
      id: '0193e3a0-0000-7000-8000-0000000000ee',
    });
    for (const field of schema.required) expect(envelope).toHaveProperty(field);
    for (const field of schema.properties.data.properties.payment.required)
      expect(envelope.data).toHaveProperty(['payment', field]);
    expect(envelope).toMatchObject({
      id: '0193e3a0-0000-7000-8000-0000000000ee',
      version: 1,
      occurredAt: '2026-12-18T10:00:00.000Z',
      paymentId: payment.id,
      sequence: 3,
    });
  });

  it('uses exactly the event types of the contract', () => {
    expect([...PAYMENT_DOMAIN_EVENT_TYPES].sort()).toEqual(
      [...schema.properties.type.enum].sort(),
    );
  });
});
