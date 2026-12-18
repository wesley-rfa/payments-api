import { subscribesTo } from './webhook-endpoint.js';

describe('subscribesTo', () => {
  it('matches every type with *, including future ones', () => {
    expect(subscribesTo(['*'], 'payment.created')).toBe(true);
    expect(subscribesTo(['*'], 'refund.succeeded')).toBe(true);
  });

  it('matches only the listed types otherwise', () => {
    expect(subscribesTo(['payment.captured'], 'payment.captured')).toBe(true);
    expect(subscribesTo(['payment.captured'], 'payment.created')).toBe(false);
  });
});
