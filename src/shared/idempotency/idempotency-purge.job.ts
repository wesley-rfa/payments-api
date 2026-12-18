import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { IdempotencyStore } from './idempotency.store.js';

export const PURGE_INTERVAL_MS = 10 * 60 * 1000;
export const PURGE_BATCH_SIZE = 1000;

/**
 * Deletes expired idempotency records every 10 minutes, in batches, so the
 * table does not grow forever (research R9). Several instances purging at
 * once is harmless.
 */
@Injectable()
export class IdempotencyPurgeJob {
  private readonly logger = new Logger(IdempotencyPurgeJob.name);

  constructor(private readonly store: IdempotencyStore) {}

  @Interval('idempotency-purge', PURGE_INTERVAL_MS)
  async run(): Promise<number> {
    let total = 0;
    try {
      for (;;) {
        const deleted = await this.store.purgeExpired(PURGE_BATCH_SIZE);
        total += deleted;
        if (deleted < PURGE_BATCH_SIZE) break;
      }
      if (total > 0) {
        this.logger.log({ msg: 'Purged expired idempotency records', total });
      }
    } catch (error) {
      this.logger.warn({
        msg: 'Idempotency purge failed; it runs again later',
        purged: total,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return total;
  }
}
