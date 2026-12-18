import {
  type BeforeApplicationShutdown,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { AppConfigService } from '../../../config/app-config.service.js';
import {
  type AttemptOutcome,
  afterAttempt,
  type RetrySchedule,
} from '../domain/backoff.js';
import {
  type ClaimedDelivery,
  WebhookDeliveryRepository,
} from '../domain/ports.js';
import { SecretBox } from '../infrastructure/secret-box.js';
import { WebhookSender } from '../infrastructure/webhook-sender.js';

/** How long shutdown lets attempts in progress finish before aborting them. */
export const WORKER_SHUTDOWN_WAIT_MS = 1_000;
/** A lease outlives an attempt by this much, so it never expires mid-attempt. */
export const LEASE_MARGIN_MS = 15_000;
/** `last_error` is VARCHAR(500). */
const MAX_ERROR_LENGTH = 500;

/**
 * Sends due webhook deliveries (feature 005, research R4). Runs in every
 * instance with a fixed number of slots: it claims only as many deliveries as
 * it has free slots, sends each at once, and records the result under the
 * lease it claimed. A stop or crash mid-attempt leaves the lease to expire,
 * and the attempt is made again (at least once).
 */
@Injectable()
export class WebhookWorker
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(WebhookWorker.name);
  private readonly inFlight = new Set<Promise<void>>();
  private readonly abort = new AbortController();
  private timer: NodeJS.Timeout | null = null;
  private claiming: Promise<void> | null = null;
  private stopped = false;

  constructor(
    private readonly deliveries: WebhookDeliveryRepository,
    private readonly sender: WebhookSender,
    private readonly secrets: SecretBox,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('WEBHOOK_WORKER_ENABLED')) {
      this.logger.log('Webhook worker disabled in this instance');
      return;
    }
    this.schedule(0);
  }

  private get retrySchedule(): RetrySchedule {
    return {
      maxAttempts: this.config.get('WEBHOOK_MAX_ATTEMPTS'),
      baseMs: this.config.get('WEBHOOK_RETRY_BASE_MS'),
      maxMs: this.config.get('WEBHOOK_RETRY_MAX_MS'),
    };
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.fill().finally(() =>
        this.schedule(this.config.get('WEBHOOK_POLL_INTERVAL_MS')),
      );
    }, delayMs);
  }

  /** Claims deliveries for the free slots and starts them. Never throws. */
  fill(): Promise<void> {
    // One claim at a time per instance; a slot freed meanwhile waits for the next poll.
    this.claiming ??= this.claimAndStart().finally(() => {
      this.claiming = null;
    });
    return this.claiming;
  }

  private async claimAndStart(): Promise<void> {
    const free = this.config.get('WEBHOOK_CONCURRENCY') - this.inFlight.size;
    if (this.stopped || free <= 0) return;
    let claimed: ClaimedDelivery[];
    try {
      claimed = await this.deliveries.claim({
        limit: free,
        leaseMs: this.config.get('WEBHOOK_TIMEOUT_MS') + LEASE_MARGIN_MS,
        maxInFlightPerEndpoint: this.config.get(
          'WEBHOOK_MAX_IN_FLIGHT_PER_ENDPOINT',
        ),
      });
    } catch (error) {
      this.logger.warn({ msg: 'Webhook claim failed', error: message(error) });
      return;
    }
    if (this.stopped) {
      // Shutdown began while claiming: give the rows back instead of leaving
      // them leased until the lease expires.
      await this.deliveries.release(claimed).catch(() => undefined);
      return;
    }
    for (const delivery of claimed) {
      const work = this.attempt(delivery).finally(() => {
        this.inFlight.delete(work);
        // A slot is free: look for more work now rather than at the next poll.
        if (!this.stopped) this.schedule(0);
      });
      this.inFlight.add(work);
    }
  }

  private async attempt(delivery: ClaimedDelivery): Promise<void> {
    const started = Date.now();
    const attempt = delivery.attempts + 1;
    let outcome: AttemptOutcome;
    try {
      const secret = this.secrets.decrypt(
        delivery.secretCiphertext,
        delivery.endpointId,
      );
      outcome = await this.sender.send(
        {
          deliveryId: delivery.id,
          eventId: delivery.eventId,
          eventType: delivery.eventType,
          url: delivery.url,
          secret,
          body: delivery.body,
        },
        this.abort.signal,
      );
    } catch (error) {
      outcome = {
        ok: false,
        statusCode: null,
        error: message(error).slice(0, MAX_ERROR_LENGTH),
      };
    }
    // Cut by shutdown: not the endpoint's fault. The lease expires and the
    // attempt is made again by this or another instance.
    if (this.abort.signal.aborted) return;

    const next = afterAttempt(attempt, outcome, this.retrySchedule);
    // Logs carry the endpoint id, never its URL (it may hold a token).
    const context = {
      deliveryId: delivery.id,
      endpointId: delivery.endpointId,
      merchantId: delivery.merchantId,
      eventId: delivery.eventId,
      type: delivery.eventType,
      correlationId: delivery.correlationId,
      attempt,
      statusCode: outcome.statusCode,
      durationMs: Date.now() - started,
    };
    try {
      const recorded = await this.deliveries.recordAttempt(
        delivery.id,
        delivery.leaseToken,
        {
          at: new Date(),
          statusCode: outcome.statusCode,
          error: outcome.ok ? null : outcome.error,
          next,
        },
      );
      if (!recorded) {
        this.logger.debug({
          msg: 'Webhook result discarded: lease lost',
          ...context,
        });
        return;
      }
    } catch (error) {
      this.logger.warn({
        msg: 'Webhook result not recorded',
        ...context,
        error: message(error),
      });
      return;
    }
    if (next.status === 'delivered')
      this.logger.log({ msg: 'Webhook delivered', ...context });
    else if (next.status === 'dead')
      this.logger.warn({
        msg: 'Webhook delivery dead',
        ...context,
        error: outcome.ok ? null : outcome.error,
      });
    else
      this.logger.warn({
        msg: 'Webhook attempt failed; retrying later',
        ...context,
        error: outcome.ok ? null : outcome.error,
        retryInMs: next.retryInMs,
      });
  }

  /** Waits until every attempt in progress is done (tests). */
  async idle(): Promise<void> {
    while (this.claiming || this.inFlight.size > 0)
      await Promise.allSettled([this.claiming, ...this.inFlight]);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.claiming === null && this.inFlight.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    const waited = await Promise.race([
      this.idle().then(() => 'done' as const),
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), WORKER_SHUTDOWN_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (waited === 'late') {
      this.logger.warn({
        msg: 'Aborting webhook attempts for shutdown',
        count: this.inFlight.size,
      });
      this.abort.abort();
      await this.idle();
    }
  }
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
