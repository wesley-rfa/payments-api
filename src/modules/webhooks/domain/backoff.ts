/** Retry schedule of webhook deliveries (research R5). */
export interface RetrySchedule {
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
}

/**
 * Wait after failed attempt `attempt` (1-based): base × 2^(attempt-1), capped,
 * with equal jitter (between half and all of it), so endpoints recovering at
 * the same time are not hit by every retry at once.
 */
export function nextAttemptDelay(
  attempt: number,
  schedule: Pick<RetrySchedule, 'baseMs' | 'maxMs'>,
  random: () => number = Math.random,
): number {
  const full = Math.min(
    schedule.baseMs * 2 ** Math.max(attempt - 1, 0),
    schedule.maxMs,
  );
  return Math.round(full / 2 + random() * (full / 2));
}

export type AttemptOutcome =
  | { ok: true; statusCode: number }
  | { ok: false; statusCode: number | null; error: string | null };

export type NextState =
  | { status: 'delivered' }
  | { status: 'pending'; retryInMs: number }
  | { status: 'dead' };

/** What a delivery becomes after its attempt number `attempt` ended with `outcome`. */
export function afterAttempt(
  attempt: number,
  outcome: AttemptOutcome,
  schedule: RetrySchedule,
  random: () => number = Math.random,
): NextState {
  if (outcome.ok) return { status: 'delivered' };
  if (attempt >= schedule.maxAttempts) return { status: 'dead' };
  return {
    status: 'pending',
    retryInMs: nextAttemptDelay(attempt, schedule, random),
  };
}
