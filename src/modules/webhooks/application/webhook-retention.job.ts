import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { WebhookDeliveryRepository } from '../domain/ports.js';

/** Finished deliveries are kept this long (FR-019, open question 19). */
export const DELIVERY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const WEBHOOK_RETENTION_INTERVAL_MS = 10 * 60 * 1000;
export const WEBHOOK_RETENTION_BATCH_SIZE = 1000;

/**
 * Every 10 minutes: deletes delivered, dead and canceled deliveries older than
 * 30 days, in batches, and cancels any pending delivery left for a deleted
 * endpoint (a safety net: deleting an endpoint already cancels them).
 */
@Injectable()
export class WebhookRetentionJob {
  private readonly logger = new Logger(WebhookRetentionJob.name);

  constructor(private readonly deliveries: WebhookDeliveryRepository) {}

  @Interval('webhook-retention', WEBHOOK_RETENTION_INTERVAL_MS)
  async run(now = new Date()): Promise<{ purged: number; canceled: number }> {
    const before = new Date(now.getTime() - DELIVERY_RETENTION_MS);
    const result = { purged: 0, canceled: 0 };
    try {
      result.canceled = await drain((limit) =>
        this.deliveries.cancelOrphaned(limit),
      );
      result.purged = await drain((limit) =>
        this.deliveries.purgeFinished(before, limit),
      );
      if (result.purged + result.canceled > 0)
        this.logger.log({ msg: 'Webhook deliveries cleaned up', ...result });
    } catch (error) {
      this.logger.warn({
        msg: 'Webhook retention failed; it runs again later',
        ...result,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return result;
  }
}

async function drain(
  step: (limit: number) => Promise<number>,
): Promise<number> {
  let total = 0;
  for (;;) {
    const changed = await step(WEBHOOK_RETENTION_BATCH_SIZE);
    total += changed;
    if (changed < WEBHOOK_RETENTION_BATCH_SIZE) return total;
  }
}
