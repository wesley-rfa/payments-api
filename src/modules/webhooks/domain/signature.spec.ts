import { createHmac } from 'node:crypto';
import { sign, signatureHeader } from './signature.js';

describe('signatureHeader', () => {
  const secret = 'whsec_test';
  const body = '{"id":"evt_1"}';
  const now = new Date('2026-12-18T12:00:00.900Z');

  it('signs "<t>.<body>" with HMAC-SHA-256 and the unix time in seconds', () => {
    const t = 1797595200;
    const expected = createHmac('sha256', secret)
      .update(`${t}.${body}`)
      .digest('hex');
    expect(signatureHeader(secret, body, now)).toBe(`t=${t},v1=${expected}`);
  });

  it('changes with one byte of the body, the timestamp or the secret', () => {
    const base = sign(secret, 1, body);
    expect(sign(secret, 1, `${body} `)).not.toBe(base);
    expect(sign(secret, 2, body)).not.toBe(base);
    expect(sign('whsec_other', 1, body)).not.toBe(base);
  });
});
