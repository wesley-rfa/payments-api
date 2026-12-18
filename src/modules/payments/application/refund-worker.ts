import {
  type BeforeApplicationShutdown,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { AppConfigService } from '../../../config/app-config.service.js';
import { type RefundLease, RefundRepository } from '../domain/ports.js';
import { FinishRefund } from './finish-refund.js';

/** How long shutdown waits for refunds in flight; the rest keep their lease. */
export const REFUND_WORKER_SHUTDOWN_WAIT_MS = 1_000;

/**
 * Finishes refunds whose provider answer was unknown (feature 006, research
 * R6). Every instance runs it; the lease taken with `FOR UPDATE SKIP LOCKED`
 * gives each due refund to one instance at a time. A stop or a crash mid
 * attempt leaves the lease to expire, and the provider key makes the next
 * attempt safe.
 */
@Injectable()
export class RefundWorker
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(RefundWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly refunds: RefundRepository,
    private readonly finishRefund: FinishRefund,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('REFUND_WORKER_ENABLED')) {
      this.logger.log('Refund worker disabled in this instance');
      return;
    }
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick().finally(() =>
        this.schedule(this.config.get('REFUND_RETRY_POLL_MS')),
      );
    }, delayMs);
  }

  /** Claims due refunds and attempts each once. Never throws. */
  tick(): Promise<void> {
    this.running ??= this.claimAndAttempt().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async claimAndAttempt(): Promise<void> {
    if (this.stopped) return;
    let leases: RefundLease[];
    try {
      leases = await this.refunds.claimDue(
        this.config.get('REFUND_RETRY_BATCH'),
        this.finishRefund.workerLeaseMs(),
      );
    } catch (error) {
      this.logger.warn({ msg: 'Refund claim failed', error: message(error) });
      return;
    }
    await Promise.all(leases.map((lease) => this.attempt(lease)));
  }

  private async attempt(lease: RefundLease): Promise<void> {
    const context = {
      refundId: lease.refund.id,
      paymentId: lease.refund.paymentId,
      merchantId: lease.refund.merchantId,
      attempt: lease.refund.attempts + 1,
    };
    try {
      const refund = await this.finishRefund.execute(lease);
      this.logger.log({
        msg: 'Refund attempted',
        ...context,
        status: refund.status,
      });
    } catch (error) {
      // The lease expires and the refund is attempted again.
      this.logger.warn({
        msg: 'Refund attempt not recorded',
        ...context,
        error: message(error),
      });
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.running) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.running,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, REFUND_WORKER_SHUTDOWN_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
