/** Exponential backoff with equal jitter, shared by webhooks and refunds (decision 061). */
export interface BackoffSchedule {
  baseMs: number;
  maxMs: number;
}

/**
 * Wait after failed attempt `attempt` (1-based): base × 2^(attempt-1), capped,
 * with equal jitter (between half and all of it), so retries of many items
 * that failed together do not all come back at the same moment.
 */
export function nextAttemptDelay(
  attempt: number,
  schedule: BackoffSchedule,
  random: () => number = Math.random,
): number {
  const full = Math.min(
    schedule.baseMs * 2 ** Math.max(attempt - 1, 0),
    schedule.maxMs,
  );
  return Math.round(full / 2 + random() * (full / 2));
}
