import { WEBHOOK_EVENT_TYPES } from '../domain/webhook-endpoint.js';
import { createEndpointSchema } from './schemas.js';

const parse = (eventTypes: unknown) =>
  createEndpointSchema.safeParse({
    url: 'https://example.com/hooks',
    eventTypes,
  });

describe('webhook endpoint event types (feature 006)', () => {
  it('accepts the refund types and all nine types at once', () => {
    expect(parse(['refund.created', 'payment.refunded']).success).toBe(true);
    expect(WEBHOOK_EVENT_TYPES).toHaveLength(9);
    expect(parse([...WEBHOOK_EVENT_TYPES]).success).toBe(true);
    expect(parse(['*']).success).toBe(true);
  });

  it.each([
    ['no types', []],
    ['a repeated type', ['refund.created', 'refund.created']],
    ['an unknown type', ['refund.reversed']],
    ['the wildcard with a type', ['*', 'refund.failed']],
    ['ten entries', [...WEBHOOK_EVENT_TYPES, 'payment.created']],
  ])('rejects %s', (_, eventTypes) => {
    expect(parse(eventTypes).success).toBe(false);
  });
});
