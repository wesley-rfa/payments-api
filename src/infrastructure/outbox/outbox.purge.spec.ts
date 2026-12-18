import {
  EVENT_RETENTION_MS,
  OUTBOX_PURGE_BATCH_SIZE,
  OutboxPurgeJob,
} from './outbox.purge.js';
import type { OutboxRepository } from './outbox.repository.js';

const returning = (...batches: (number | Error)[]) =>
  vi.fn(() => {
    const next = batches.shift() ?? 0;
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });

describe('OutboxPurgeJob', () => {
  const now = new Date('2026-12-18T12:00:00.000Z');
  const before = new Date(now.getTime() - EVENT_RETENTION_MS);

  it('purges published events and inbox records older than 7 days, batch by batch', async () => {
    const purgePublished = returning(OUTBOX_PURGE_BATCH_SIZE, 3);
    const purgeProcessed = returning(5);
    const job = new OutboxPurgeJob({
      purgePublished,
      purgeProcessed,
    } as unknown as OutboxRepository);
    await expect(job.run(now)).resolves.toEqual({
      events: OUTBOX_PURGE_BATCH_SIZE + 3,
      processed: 5,
    });
    expect(purgePublished).toHaveBeenCalledTimes(2);
    expect(purgePublished).toHaveBeenCalledWith(
      before,
      OUTBOX_PURGE_BATCH_SIZE,
    );
    expect(purgeProcessed).toHaveBeenCalledWith(
      before,
      OUTBOX_PURGE_BATCH_SIZE,
    );
  });

  it('logs and stops on a failure, to try again at the next run', async () => {
    const job = new OutboxPurgeJob({
      purgePublished: returning(2),
      purgeProcessed: returning(new Error('db down')),
    } as unknown as OutboxRepository);
    await expect(job.run(now)).resolves.toEqual({ events: 2, processed: 0 });
  });
});
