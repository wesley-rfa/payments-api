import type { WebhookDeliveryRepository } from '../domain/ports.js';
import {
  DELIVERY_RETENTION_MS,
  WEBHOOK_RETENTION_BATCH_SIZE,
  WebhookRetentionJob,
} from './webhook-retention.job.js';

describe('WebhookRetentionJob', () => {
  it('drains in batches and cuts at 30 days', async () => {
    const purgeFinished = vi
      .fn()
      .mockResolvedValueOnce(WEBHOOK_RETENTION_BATCH_SIZE)
      .mockResolvedValueOnce(WEBHOOK_RETENTION_BATCH_SIZE)
      .mockResolvedValueOnce(7);
    const cancelOrphaned = vi.fn().mockResolvedValueOnce(2);
    const job = new WebhookRetentionJob({
      purgeFinished,
      cancelOrphaned,
    } as unknown as WebhookDeliveryRepository);
    const now = new Date('2026-12-18T12:00:00Z');
    expect(await job.run(now)).toEqual({
      purged: 2 * WEBHOOK_RETENTION_BATCH_SIZE + 7,
      canceled: 2,
    });
    expect(purgeFinished).toHaveBeenCalledTimes(3);
    expect(purgeFinished.mock.calls[0]![0]).toEqual(
      new Date(now.getTime() - DELIVERY_RETENTION_MS),
    );
  });

  it('never throws: a failure waits for the next run', async () => {
    const job = new WebhookRetentionJob({
      cancelOrphaned: vi.fn().mockRejectedValue(new Error('db down')),
      purgeFinished: vi.fn(),
    } as unknown as WebhookDeliveryRepository);
    await expect(job.run()).resolves.toEqual({ purged: 0, canceled: 0 });
  });
});
