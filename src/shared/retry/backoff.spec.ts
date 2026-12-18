import { nextAttemptDelay } from './backoff.js';

const schedule = { baseMs: 1_000, maxMs: 5_000 };

describe('nextAttemptDelay', () => {
  it('doubles from the base, capped, between half and all of it', () => {
    expect(nextAttemptDelay(1, schedule, () => 0)).toBe(500);
    expect(nextAttemptDelay(1, schedule, () => 1)).toBe(1_000);
    expect(nextAttemptDelay(2, schedule, () => 1)).toBe(2_000);
    expect(nextAttemptDelay(3, schedule, () => 0)).toBe(2_000);
    expect(nextAttemptDelay(4, schedule, () => 1)).toBe(5_000);
    expect(nextAttemptDelay(30, schedule, () => 0.5)).toBe(3_750);
  });

  it('stays within bounds for random jitter', () => {
    for (let i = 0; i < 1_000; i += 1) {
      const delay = nextAttemptDelay(2, schedule);
      expect(delay).toBeGreaterThanOrEqual(1_000);
      expect(delay).toBeLessThanOrEqual(2_000);
    }
  });
});
