import {
  InvalidEnvelopeError,
  parseEnvelope,
  toEnvelope,
} from './event-envelope.js';

const valid = {
  id: '0193e3a0-0000-7000-8000-000000000001',
  type: 'payment.created',
  version: 1,
  occurredAt: '2026-12-18T10:00:00.000Z',
  merchantId: '0193e3a0-0000-7000-8000-0000000000aa',
  sequence: 1,
  paymentId: '0193e3a0-0000-7000-8000-000000000002',
  data: {},
};

describe('toEnvelope', () => {
  it('joins the common columns and the payload', () => {
    expect(
      toEnvelope({
        id: valid.id,
        type: valid.type,
        schemaVersion: 1,
        merchantId: valid.merchantId,
        sequence: 1,
        occurredAt: new Date(valid.occurredAt),
        payload: { paymentId: valid.paymentId, data: {} },
      }),
    ).toEqual(valid);
  });
});

describe('parseEnvelope', () => {
  it('accepts a valid envelope and keeps unknown fields', () => {
    const body = Buffer.from(JSON.stringify({ ...valid, extra: 'kept' }));
    expect(parseEnvelope(body)).toEqual({ ...valid, extra: 'kept' });
  });

  it.each([
    ['not JSON', '{nope'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a bad id', JSON.stringify({ ...valid, id: 'x' })],
    ['no type', JSON.stringify({ ...valid, type: '' })],
    ['version 0', JSON.stringify({ ...valid, version: 0 })],
    ['a bad merchant', JSON.stringify({ ...valid, merchantId: 1 })],
    ['sequence 0', JSON.stringify({ ...valid, sequence: 0 })],
    ['a bad date', JSON.stringify({ ...valid, occurredAt: 'yesterday' })],
    ['an empty object', '{}'],
  ])('rejects %s', (_, body) => {
    expect(() => parseEnvelope(body)).toThrow(InvalidEnvelopeError);
  });
});
