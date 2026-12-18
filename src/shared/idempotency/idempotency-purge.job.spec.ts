import {
  IdempotencyPurgeJob,
  PURGE_BATCH_SIZE,
} from './idempotency-purge.job.js';
import type { IdempotencyStore } from './idempotency.store.js';

const storeReturning = (...batches: (number | Error)[]) => {
  const purgeExpired = vi.fn(() => {
    const next = batches.shift() ?? 0;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return {
    store: { purgeExpired } as unknown as IdempotencyStore,
    purgeExpired,
  };
};

describe('IdempotencyPurgeJob', () => {
  it('purges batch after batch until a batch is short', async () => {
    const { store, purgeExpired } = storeReturning(
      PURGE_BATCH_SIZE,
      PURGE_BATCH_SIZE,
      7,
    );
    await expect(new IdempotencyPurgeJob(store).run()).resolves.toBe(
      2 * PURGE_BATCH_SIZE + 7,
    );
    expect(purgeExpired).toHaveBeenCalledTimes(3);
    expect(purgeExpired).toHaveBeenCalledWith(PURGE_BATCH_SIZE);
  });

  it('stops after one call when nothing expired', async () => {
    const { store, purgeExpired } = storeReturning(0);
    await expect(new IdempotencyPurgeJob(store).run()).resolves.toBe(0);
    expect(purgeExpired).toHaveBeenCalledOnce();
  });

  it('never throws: a failure is logged and the next run tries again', async () => {
    const { store } = storeReturning(PURGE_BATCH_SIZE, new Error('db down'));
    await expect(new IdempotencyPurgeJob(store).run()).resolves.toBe(
      PURGE_BATCH_SIZE,
    );
  });
});
