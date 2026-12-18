import type { EventEnvelope } from '../../shared/events/event-envelope.js';
import { toSummaryEntry, UnusableEventError } from './summary-entry.js';

const event = (
  payment: Record<string, unknown> | undefined,
  extra = {},
): EventEnvelope => ({
  id: '0193e3a0-0000-7000-8000-000000000001',
  type: 'payment.captured',
  version: 1,
  occurredAt: '2026-12-18T10:00:00.000Z',
  merchantId: 'm-1',
  sequence: 3,
  paymentId: 'p-1',
  data: payment === undefined ? undefined : { payment },
  ...extra,
});

const payment = {
  id: 'p-1',
  currency: 'BRL',
  amount: 1999,
  status: 'captured',
};

describe('toSummaryEntry', () => {
  it('takes the payment’s state after the event and the event’s sequence', () => {
    expect(toSummaryEntry(event(payment))).toEqual({
      paymentId: 'p-1',
      merchantId: 'm-1',
      currency: 'BRL',
      amount: 1999,
      status: 'captured',
      sequence: 3,
    });
  });

  it.each([
    ['no payment', undefined],
    ['another payment id', { ...payment, id: 'p-2' }],
    ['an unknown currency', { ...payment, currency: 'JPY' }],
    ['a zero amount', { ...payment, amount: 0 }],
    ['a fractional amount', { ...payment, amount: 10.5 }],
    ['an unknown status', { ...payment, status: 'refunded_twice' }],
  ])('rejects an event with %s', (_, value) => {
    expect(() => toSummaryEntry(event(value))).toThrow(UnusableEventError);
  });
});
