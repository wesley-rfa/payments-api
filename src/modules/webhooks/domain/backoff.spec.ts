import { afterAttempt } from './backoff.js';

const schedule = { maxAttempts: 4, baseMs: 1_000, maxMs: 5_000 };

describe('afterAttempt', () => {
  it('is delivered on success, whatever the attempt', () => {
    expect(afterAttempt(4, { ok: true, statusCode: 204 }, schedule)).toEqual({
      status: 'delivered',
    });
  });

  it('retries a failure before the last attempt, then is dead', () => {
    const failure = { ok: false as const, statusCode: 500, error: null };
    expect(afterAttempt(1, failure, schedule, () => 1)).toEqual({
      status: 'pending',
      retryInMs: 1_000,
    });
    expect(afterAttempt(3, failure, schedule, () => 1)).toEqual({
      status: 'pending',
      retryInMs: 4_000,
    });
    expect(afterAttempt(4, failure, schedule)).toEqual({ status: 'dead' });
  });
});
