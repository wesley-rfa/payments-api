import { readFileSync } from 'node:fs';
import {
  buildRefundEventRecord,
  REFUND_DOMAIN_EVENT_TYPES,
} from './refund-domain-event.js';
import type { Refund } from './refund.js';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const schema = JSON.parse(
  readFileSync(
    new URL(
      '../../../../specs/006-refunds/contracts/refund-event.schema.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { properties: { type: { enum: string[] } } };

const refund: Refund = {
  id: 'r-1',
  paymentId: 'p-1',
  merchantId: 'm-1',
  amount: 300,
  currency: 'BRL',
  status: 'pending',
  reason: 'duplicate',
  requestedAmount: null,
  failureCode: null,
  providerReference: null,
  attempts: 0,
  lastError: null,
  createdAt: NOW,
  updatedAt: NOW,
  succeededAt: null,
  failedAt: null,
};

describe('buildRefundEventRecord', () => {
  it('lists exactly the event types of the contract', () => {
    expect([...REFUND_DOMAIN_EVENT_TYPES]).toEqual(schema.properties.type.enum);
  });

  it('records a reserved refund as refund.created, sequence 1', () => {
    expect(buildRefundEventRecord(refund, NOW)).toEqual({
      type: 'refund.created',
      schemaVersion: 1,
      aggregateType: 'refund',
      aggregateId: 'r-1',
      merchantId: 'm-1',
      sequence: 1,
      occurredAt: NOW,
      payload: {
        refundId: 'r-1',
        paymentId: 'p-1',
        previousStatus: null,
        data: {
          refund: expect.objectContaining({
            id: 'r-1',
            status: 'pending',
            reason: 'duplicate',
          }),
        },
      },
    });
  });

  it.each(['succeeded', 'failed'] as const)(
    'records a %s refund as its second event',
    (status) => {
      const record = buildRefundEventRecord({ ...refund, status }, NOW);
      expect(record).toMatchObject({
        type: `refund.${status}`,
        sequence: 2,
        payload: { previousStatus: 'pending', data: { refund: { status } } },
      });
    },
  );
});
