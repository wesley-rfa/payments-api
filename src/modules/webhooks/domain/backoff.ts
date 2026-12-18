import { nextAttemptDelay } from '../../../shared/retry/backoff.js';

/** Retry schedule of webhook deliveries (research R5). */
export interface RetrySchedule {
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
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
