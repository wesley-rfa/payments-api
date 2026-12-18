import type { AppConfigService } from '../../../config/app-config.service.js';
import type { RefundLease, RefundRepository } from '../domain/ports.js';
import type { Refund } from '../domain/refund.js';
import type { FinishRefund } from './finish-refund.js';
import { RefundWorker } from './refund-worker.js';

const lease = (id: string): RefundLease => ({
  refund: { id, paymentId: 'p', merchantId: 'm', attempts: 1 } as Refund,
  leaseToken: `lease-${id}`,
});

function setup(enabled = true) {
  const refunds = {
    claimDue: vi.fn<RefundRepository['claimDue']>().mockResolvedValue([]),
  };
  const finish = {
    workerLeaseMs: () => 21_300,
    execute: vi
      .fn<FinishRefund['execute']>()
      .mockResolvedValue({ status: 'succeeded' } as Refund),
  };
  const config = {
    get: (key: string) =>
      ({
        REFUND_WORKER_ENABLED: enabled,
        REFUND_RETRY_POLL_MS: 60_000,
        REFUND_RETRY_BATCH: 10,
      })[key],
  } as unknown as AppConfigService;
  const worker = new RefundWorker(
    refunds as unknown as RefundRepository,
    finish as unknown as FinishRefund,
    config,
  );
  return { worker, refunds, finish };
}

describe('RefundWorker', () => {
  it('claims a batch with the worker lease and attempts each refund', async () => {
    const { worker, refunds, finish } = setup();
    refunds.claimDue.mockResolvedValueOnce([lease('a'), lease('b')]);
    await worker.tick();
    expect(refunds.claimDue).toHaveBeenCalledWith(10, 21_300);
    expect(finish.execute.mock.calls.map(([l]) => l.refund.id)).toEqual([
      'a',
      'b',
    ]);
  });

  it('keeps going when one attempt or the claim fails', async () => {
    const { worker, refunds, finish } = setup();
    refunds.claimDue.mockResolvedValueOnce([lease('a'), lease('b')]);
    finish.execute.mockRejectedValueOnce(new Error('busy'));
    await expect(worker.tick()).resolves.toBeUndefined();
    expect(finish.execute).toHaveBeenCalledTimes(2);
    refunds.claimDue.mockRejectedValueOnce(new Error('db down'));
    await expect(worker.tick()).resolves.toBeUndefined();
  });

  it('runs one claim at a time', async () => {
    const { worker, refunds } = setup();
    await Promise.all([worker.tick(), worker.tick()]);
    expect(refunds.claimDue).toHaveBeenCalledTimes(1);
  });

  it('does not start when disabled, and stops claiming on shutdown', async () => {
    vi.useFakeTimers();
    try {
      const disabled = setup(false);
      disabled.worker.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(disabled.refunds.claimDue).not.toHaveBeenCalled();

      const { worker, refunds } = setup();
      worker.onApplicationBootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(refunds.claimDue).toHaveBeenCalledTimes(1);
      await worker.beforeApplicationShutdown();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(refunds.claimDue).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits at most 1 s for refunds in flight on shutdown', async () => {
    vi.useFakeTimers();
    try {
      const { worker, refunds, finish } = setup();
      refunds.claimDue.mockResolvedValueOnce([lease('a')]);
      finish.execute.mockReturnValueOnce(new Promise(() => undefined));
      void worker.tick();
      await vi.advanceTimersByTimeAsync(0);
      const stopping = worker.beforeApplicationShutdown();
      await vi.advanceTimersByTimeAsync(1_000);
      await expect(stopping).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
