import type { ServerResponse } from 'node:http';
import {
  type RequestWithId,
  requestIdMiddleware,
  resolveRequestId,
} from './request-id.middleware.js';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('resolveRequestId', () => {
  it('reuses a safe client value', () => {
    expect(resolveRequestId('order-123_abc.DEF')).toBe('order-123_abc.DEF');
  });

  it('accepts exactly 128 characters', () => {
    const id = 'a'.repeat(128);
    expect(resolveRequestId(id)).toBe(id);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['too long', 'a'.repeat(129)],
    ['unsafe characters', 'abc<script>'],
    ['spaces', 'a b'],
  ])('generates a UUID when the client value is %s', (_, value) => {
    expect(resolveRequestId(value)).toMatch(UUID);
  });

  it('uses the first value of a repeated header', () => {
    expect(resolveRequestId(['first', 'second'])).toBe('first');
  });
});

describe('requestIdMiddleware', () => {
  it('sets req.id and the response header', () => {
    const req = {
      headers: { 'x-request-id': 'abc' },
    } as unknown as RequestWithId;
    const setHeader = vi.fn();
    const next = vi.fn();
    requestIdMiddleware(req, { setHeader } as unknown as ServerResponse, next);
    expect(req.id).toBe('abc');
    expect(setHeader).toHaveBeenCalledWith('X-Request-Id', 'abc');
    expect(next).toHaveBeenCalledOnce();
  });
});
