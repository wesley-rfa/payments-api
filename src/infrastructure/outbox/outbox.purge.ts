import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { OutboxRepository } from './outbox.repository.js';

export const EVENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const OUTBOX_PURGE_INTERVAL_MS = 10 * 60 * 1000;
export const OUTBOX_PURGE_BATCH_SIZE = 1000;

/**
 * Deletes published outbox events and inbox records older than 7 days, in
 * batches, every 10 minutes (research R8, FR-011). The retention is longer
 * than any redelivery window, so a duplicate can never arrive after its inbox
 * record is gone. Unpublished events are never deleted.
 */
@Injectable()
export class OutboxPurgeJob {
  private readonly logger = new Logger(OutboxPurgeJob.name);

  constructor(private readonly outbox: OutboxRepository) {}

  @Interval('outbox-purge', OUTBOX_PURGE_INTERVAL_MS)
  async run(now = new Date()): Promise<{ events: number; processed: number }> {
    const before = new Date(now.getTime() - EVENT_RETENTION_MS);
    const purged = { events: 0, processed: 0 };
    try {
      purged.events = await this.drain((limit) =>
        this.outbox.purgePublished(before, limit),
      );
      purged.processed = await this.drain((limit) =>
        this.outbox.purgeProcessed(before, limit),
      );
      if (purged.events + purged.processed > 0) {
        this.logger.log({ msg: 'Purged old events', ...purged });
      }
    } catch (error) {
      this.logger.warn({
        msg: 'Event purge failed; it runs again later',
        ...purged,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return purged;
  }

  private async drain(
    purge: (limit: number) => Promise<number>,
  ): Promise<number> {
    let total = 0;
    for (;;) {
      const deleted = await purge(OUTBOX_PURGE_BATCH_SIZE);
      total += deleted;
      if (deleted < OUTBOX_PURGE_BATCH_SIZE) return total;
    }
  }
}
