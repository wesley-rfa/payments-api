import { isCurrency, isValidAmount, MAX_AMOUNT, MINOR_UNITS } from './money.js';
import {
  newPayment,
  NOT_YET_PROCESSED,
  type Payment,
  type PaymentRequest,
  samePaymentRequest,
} from './payment.js';

describe('money', () => {
  it.each([1, 1050, MAX_AMOUNT])('accepts the amount %s', (amount) => {
    expect(isValidAmount(amount)).toBe(true);
  });

  it.each([0, -1, 10.5, MAX_AMOUNT + 1, Number.NaN, Infinity])(
    'rejects the amount %s',
    (amount) => {
      expect(isValidAmount(amount)).toBe(false);
    },
  );

  it('accepts BRL, USD and EUR in upper case only', () => {
    expect(['BRL', 'USD', 'EUR'].every(isCurrency)).toBe(true);
    expect(['brl', 'JPY', ''].some(isCurrency)).toBe(false);
    expect(MINOR_UNITS.BRL).toBe(2);
  });
});

describe('payment', () => {
  it('starts pending, with null description and empty metadata by default', () => {
    expect(newPayment({ amount: 1050, currency: 'BRL' })).toEqual({
      amount: 1050,
      currency: 'BRL',
      status: 'pending',
      description: null,
      metadata: {},
    });
  });

  const existing: Payment = {
    id: 'p1',
    merchantId: 'm1',
    amount: 1050,
    currency: 'BRL',
    status: 'pending',
    description: null,
    metadata: { orderId: '1' },
    idempotencyKey: 'k',
    ...NOT_YET_PROCESSED,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('recognizes the request that created a payment', () => {
    expect(
      samePaymentRequest(existing, {
        amount: 1050,
        currency: 'BRL',
        metadata: { orderId: '1' },
      }),
    ).toBe(true);
    expect(
      samePaymentRequest(
        { ...existing, metadata: {} },
        { amount: 1050, currency: 'BRL', description: null },
      ),
    ).toBe(true);
  });

  it.each<Partial<PaymentRequest>>([
    { amount: 1051 },
    { currency: 'USD' },
    { description: 'x' },
    { metadata: { orderId: '2' } },
    { metadata: { orderId: '1', extra: 'y' } },
    { metadata: {} },
  ])('tells a different request apart: %j', (change) => {
    expect(
      samePaymentRequest(existing, {
        amount: 1050,
        currency: 'BRL',
        metadata: { orderId: '1' },
        ...change,
      }),
    ).toBe(false);
  });
});
