import {
  type BeforeApplicationShutdown,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service.js';
import { toEnvelope } from '../../shared/events/event-envelope.js';
import { EventPublisher } from '../messaging/event-publisher.js';
import { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import { type ClaimedEvent, OutboxRepository } from './outbox.repository.js';

/** How long shutdown waits for the round in progress (research R8). */
export const RELAY_SHUTDOWN_WAIT_MS = 2_000;
const FIRST_BACKOFF_MS = 1_000;

/** Delay before the next try after `attempts` failed publications (1 s doubling, capped). */
export const relayBackoffMs = (attempts: number, maxMs: number): number =>
  Math.min(FIRST_BACKOFF_MS * 2 ** Math.max(attempts - 1, 0), maxMs);

export interface RoundResult {
  claimed: number;
  published: number;
  failed: number;
  released: number;
}

const EMPTY: RoundResult = { claimed: 0, published: 0, failed: 0, released: 0 };

/**
 * Publishes waiting outbox events (research R4). Runs in every instance as a
 * chain of rounds that never overlap: claim with a lease, publish outside any
 * transaction, then record each outcome. Delivery is at least once.
 */
@Injectable()
export class OutboxRelay
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(OutboxRelay.name);
  private timer: NodeJS.Timeout | null = null;
  private round: Promise<RoundResult> | null = null;
  private stopped = false;
  /** Rounds in a row that ended with unconfirmed events: drives the idle backoff. */
  private unknownStreak = 0;

  constructor(
    private readonly outbox: OutboxRepository,
    private readonly publisher: EventPublisher,
    private readonly connection: RabbitMqConnection,
    private readonly config: AppConfigService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('OUTBOX_RELAY_ENABLED')) {
      this.logger.log('Outbox relay disabled in this instance');
      return;
    }
    this.schedule(0);
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.round = this.runOnce();
      void this.round.then((result) => {
        this.round = null;
        this.schedule(this.nextDelay(result));
      });
    }, delayMs);
  }

  /**
   * Right away after a full batch that all went out; after the poll interval
   * normally; with a growing delay while the broker does not answer, so a
   * slow or broken broker gets neither a hot loop nor a storm of copies (FR-004).
   */
  private nextDelay(result: RoundResult): number {
    const poll = this.config.get('OUTBOX_POLL_INTERVAL_MS');
    if (result.released > 0) {
      this.unknownStreak += 1;
      return Math.min(
        poll * 2 ** this.unknownStreak,
        this.config.get('OUTBOX_MAX_BACKOFF_MS'),
      );
    }
    this.unknownStreak = 0;
    const full = result.claimed >= this.config.get('OUTBOX_BATCH_SIZE');
    return full && result.published === result.claimed ? 0 : poll;
  }

  /** One round. Never throws: a failed round is logged and the next one tries again. */
  async runOnce(): Promise<RoundResult> {
    if (!this.connection.isConnected()) return EMPTY;
    let claimed: ClaimedEvent[];
    try {
      claimed = await this.outbox.claim(this.config.get('OUTBOX_BATCH_SIZE'));
    } catch (error) {
      this.logger.warn({ msg: 'Outbox claim failed', error: message(error) });
      return EMPTY;
    }
    if (claimed.length === 0) return EMPTY;

    const outcomes = await this.publisher.publish(
      claimed.map((row) => ({
        id: row.id,
        type: row.type,
        body: Buffer.from(JSON.stringify(toEnvelope(row))),
        correlationId: row.correlationId,
        occurredAt: row.occurredAt,
      })),
    );
    const byId = new Map(claimed.map((row) => [row.id, row]));
    const confirmed: string[] = [];
    const unknown: string[] = [];
    let failed = 0;
    try {
      for (const outcome of outcomes) {
        if (outcome.status === 'confirmed') {
          confirmed.push(outcome.id);
          continue;
        }
        if (outcome.status === 'unknown') {
          unknown.push(outcome.id);
          continue;
        }
        const row = byId.get(outcome.id)!;
        failed += 1;
        await this.outbox.markFailed(
          row.id,
          outcome.error,
          relayBackoffMs(
            row.attempts + 1,
            this.config.get('OUTBOX_MAX_BACKOFF_MS'),
          ),
        );
        this.logger.warn({
          msg: 'Event publication rejected; retrying later',
          eventId: row.id,
          type: row.type,
          correlationId: row.correlationId,
          attempts: row.attempts + 1,
          error: outcome.error,
        });
      }
      await this.outbox.markPublished(confirmed);
      await this.outbox.release(unknown);
    } catch (error) {
      // The leases expire on their own; at worst some events are published again.
      this.logger.warn({
        msg: 'Outbox bookkeeping failed',
        error: message(error),
      });
    }
    const firstUnknown = outcomes.find((o) => o.status === 'unknown');
    if (firstUnknown && firstUnknown.status !== 'confirmed') {
      this.logger.warn({
        msg: 'Broker did not confirm; events released without an attempt',
        count: unknown.length,
        error: firstUnknown.error,
      });
    }
    if (confirmed.length > 0) {
      this.logger.debug({ msg: 'Events published', count: confirmed.length });
    }
    return {
      claimed: claimed.length,
      published: confirmed.length,
      failed,
      released: unknown.length,
    };
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.round) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        this.round,
        new Promise((resolve) => {
          timer = setTimeout(resolve, RELAY_SHUTDOWN_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
  }
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
