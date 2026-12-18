import {
  type BeforeApplicationShutdown,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { ConfirmChannel, ConsumeMessage, Options } from 'amqplib';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  type EventEnvelope,
  parseEnvelope,
} from '../../shared/events/event-envelope.js';
import { truncateError } from '../outbox/outbox.repository.js';
import { isTransientDatabaseError } from '../prisma/prisma-errors.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import { ManagedChannel } from './managed-channel.js';
import {
  assertTopology,
  type ConsumerTopology,
  deadLetterQueue,
  retryQueue,
} from './topology.js';

/** How long shutdown waits for messages being handled (research R8). */
export const CONSUMER_SHUTDOWN_WAIT_MS = 2_000;
/** How long a failed message waits for its republish to be confirmed before it is requeued. */
export const REPUBLISH_CONFIRM_TIMEOUT_MS = 5_000;
/** What a handler knows about the message besides the event (feature 005). */
export interface EventMeta {
  /** The request id of the change that produced the event (FR-013 of feature 004). */
  correlationId: string | null;
}

export const ATTEMPT_HEADER = 'x-attempt';
export const ERROR_HEADER = 'x-error';

export type ProcessResult = 'processed' | 'duplicate';

/** Where a failed message goes next (research R5). */
export type FailureRoute =
  | { to: 'retry'; attempt: number; delayMs: number }
  | { to: 'dlq'; attempt: number };

/**
 * Transient failures keep their attempt number (FR-015); others use one up,
 * and the last one sends the message to the dead-letter queue.
 */
export function routeFailure(
  attempt: number,
  transient: boolean,
  maxAttempts: number,
  baseDelayMs: number,
): FailureRoute {
  if (!transient && attempt >= maxAttempts) return { to: 'dlq', attempt };
  const next = transient ? attempt : attempt + 1;
  return {
    to: 'retry',
    attempt: next,
    delayMs: baseDelayMs * 2 ** Math.min(attempt - 1, 10),
  };
}

export const attemptOf = (message: ConsumeMessage): number => {
  const value = Number(message.properties.headers?.[ATTEMPT_HEADER] ?? 1);
  return Number.isInteger(value) && value >= 1 ? value : 1;
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Base of every event consumer (research R5, R6). A subclass names its queue
 * and handles one event inside a transaction; this class does the rest:
 * - subscribes after every (re)connect, and reopens its channel after an
 *   unexpected close;
 * - records the event id in `processed_events` in the same transaction as the
 *   effect, so a duplicate is acknowledged without repeating the effect;
 * - acknowledges only after the commit (at least once);
 * - on failure republishes to the retry queue (with a delay) or the
 *   dead-letter queue, waits for the broker's confirm, then acknowledges.
 */
export abstract class EventConsumer
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  abstract readonly topology: ConsumerTopology;
  protected readonly logger = new Logger(this.constructor.name);
  private channel: ManagedChannel | null = null;
  private unsubscribe: (() => void) | null = null;
  private consumerTag: string | null = null;
  private readonly inFlight = new Set<Promise<void>>();

  protected constructor(
    protected readonly prisma: PrismaService,
    private readonly connection: RabbitMqConnection,
    private readonly config: AppConfigService,
  ) {}

  /** The effect of one event, inside the inbox transaction. */
  protected abstract handle(
    event: EventEnvelope,
    tx: Prisma.TransactionClient,
    meta: EventMeta,
  ): Promise<void>;

  onApplicationBootstrap(): void {
    if (!this.config.get('EVENT_CONSUMERS_ENABLED')) return;
    const { name } = this.topology;
    this.channel = new ManagedChannel({
      name,
      logger: this.logger,
      reopen: true,
      open: () => this.connection.channelModel.createConfirmChannel(),
      setup: async (channel) => {
        await assertTopology(channel);
        await channel.prefetch(this.config.get('CONSUMER_PREFETCH'));
        const { consumerTag } = await channel.consume(name, (message) =>
          this.onMessage(channel, message),
        );
        this.consumerTag = consumerTag;
      },
    });
    // A failed subscribe after a reconnect must not leave the consumer idle
    // until the next disconnect: keep trying with the channel's backoff.
    this.unsubscribe = this.connection.onConnected(() =>
      this.channel?.get().then(
        () => undefined,
        (error: unknown) => {
          this.logger.warn({
            msg: 'Consumer could not subscribe; retrying',
            error: errorText(error),
          });
          this.channel?.scheduleReopen();
        },
      ),
    );
  }

  /**
   * Runs the inbox transaction for one event: the first time it applies the
   * effect, after that it changes nothing (FR-007).
   */
  async process(
    event: EventEnvelope,
    meta: EventMeta = { correlationId: null },
  ): Promise<ProcessResult> {
    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.$executeRaw`
        INSERT INTO processed_events (consumer, event_id)
        VALUES (${this.topology.name}, ${event.id}::uuid)
        ON CONFLICT DO NOTHING`;
      if (inserted === 0) return 'duplicate' as const;
      await this.handle(event, tx, meta);
      return 'processed' as const;
    });
  }

  private onMessage(
    channel: ConfirmChannel,
    message: ConsumeMessage | null,
  ): void {
    if (message === null) {
      // The broker cancelled the subscription (queue deleted): start over.
      void channel.close().catch(() => undefined);
      return;
    }
    const work = this.consume(channel, message).finally(() =>
      this.inFlight.delete(work),
    );
    this.inFlight.add(work);
  }

  private async consume(
    channel: ConfirmChannel,
    message: ConsumeMessage,
  ): Promise<void> {
    const attempt = attemptOf(message);
    const context = {
      eventId: message.properties.messageId as string | undefined,
      type: message.properties.type as string | undefined,
      correlationId: message.properties.correlationId as string | undefined,
      attempt,
    };
    try {
      const result = await this.process(parseEnvelope(message.content), {
        correlationId: context.correlationId ?? null,
      });
      channel.ack(message);
      if (result === 'duplicate')
        this.logger.debug({ msg: 'Duplicate event ignored', ...context });
    } catch (error) {
      await this.fail(channel, message, attempt, error, context);
    }
  }

  private async fail(
    channel: ConfirmChannel,
    message: ConsumeMessage,
    attempt: number,
    error: unknown,
    context: Record<string, unknown>,
  ): Promise<void> {
    const transient = isTransientDatabaseError(error);
    const route = routeFailure(
      attempt,
      transient,
      this.config.get('CONSUMER_MAX_ATTEMPTS'),
      this.config.get('CONSUMER_RETRY_BASE_MS'),
    );
    const reason = truncateError(errorText(error));
    const { name } = this.topology;
    const { properties } = message;
    const options: Options.Publish = {
      persistent: true,
      messageId: properties.messageId as string | undefined,
      type: properties.type as string | undefined,
      contentType: properties.contentType as string | undefined,
      correlationId: properties.correlationId as string | undefined,
      timestamp: properties.timestamp as number | undefined,
      headers: {
        ...properties.headers,
        [ATTEMPT_HEADER]: route.attempt,
        [ERROR_HEADER]: reason,
      },
      ...(route.to === 'retry' ? { expiration: String(route.delayMs) } : {}),
    };
    const queue =
      route.to === 'retry' ? retryQueue(name) : deadLetterQueue(name);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('no confirm in time')),
          REPUBLISH_CONFIRM_TIMEOUT_MS,
        );
        channel.sendToQueue(queue, message.content, options, (err: unknown) => {
          clearTimeout(timer);
          if (err)
            reject(err instanceof Error ? err : new Error('republish failed'));
          else resolve();
        });
      });
      channel.ack(message);
      if (route.to === 'dlq') {
        this.logger.error({
          msg: 'Event dead-lettered',
          ...context,
          error: reason,
        });
      } else {
        this.logger.warn({
          msg: 'Event processing failed; retrying later',
          ...context,
          transient,
          delayMs: route.delayMs,
          error: reason,
        });
      }
    } catch (republishError) {
      // Never lose the message: give it back to the queue as it was.
      this.logger.warn({
        msg: 'Could not move a failed event; returning it to the queue',
        ...context,
        error: errorText(republishError),
      });
      try {
        channel.nack(message, false, true);
      } catch {
        // The channel is gone; the broker redelivers unacknowledged messages.
      }
    }
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.unsubscribe?.();
    const channel = this.channel?.current();
    if (channel && this.consumerTag)
      await channel.cancel(this.consumerTag).catch(() => undefined);
    if (this.inFlight.size > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled(this.inFlight),
        new Promise((resolve) => {
          timer = setTimeout(resolve, CONSUMER_SHUTDOWN_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    await this.channel?.stop();
  }
}
