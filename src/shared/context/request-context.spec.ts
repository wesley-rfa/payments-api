import type { RequestWithId } from '../http/request-id.middleware.js';
import {
  currentRequestId,
  requestContextMiddleware,
  runWithRequestId,
} from './request-context.js';

describe('request context', () => {
  it('is null outside a request', () => {
    expect(currentRequestId()).toBeNull();
  });

  it('keeps the request id across awaits', async () => {
    const seen = await runWithRequestId('req-1', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return currentRequestId();
    });
    expect(seen).toBe('req-1');
    expect(currentRequestId()).toBeNull();
  });

  it('keeps concurrent requests apart', async () => {
    const read = (id: string, delay: number) =>
      runWithRequestId(id, async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return currentRequestId();
      });
    await expect(Promise.all([read('a', 5), read('b', 1)])).resolves.toEqual([
      'a',
      'b',
    ]);
  });

  it('the middleware runs the rest of the pipeline inside the context', () => {
    let seen: string | null = null;
    requestContextMiddleware({ id: 'req-2' } as RequestWithId, {}, () => {
      seen = currentRequestId();
    });
    expect(seen).toBe('req-2');
  });

  it('the middleware passes through a request without an id', () => {
    const next = vi.fn(() => currentRequestId());
    requestContextMiddleware({} as RequestWithId, {}, next);
    expect(next).toHaveReturnedWith(null);
  });
});
