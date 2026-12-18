import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import type { ConfirmChannel, Message } from 'amqplib';
import { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import { ManagedChannel } from './managed-channel.js';
import { assertTopology, EVENTS_EXCHANGE } from './topology.js';

export const PUBLISH_CONFIRM_TIMEOUT_MS = 5_000;

export interface OutgoingEvent {
  id: string;
  type: string;
  body: Buffer;
  correlationId: string | null;
  occurredAt: Date;
}

/**
 * What happened to one message:
 * - `confirmed`: the broker stored it in at least one queue;
 * - `rejected`: the broker refused it (`nack`) or no queue took it
 *   (`NO_ROUTE`): counts as a failed attempt;
 * - `unknown`: no answer in time, no channel, or the channel closed: says
 *   nothing about the message itself, so it costs no attempt (review M1).
 */
export type PublishOutcome =
  | { id: string; status: 'confirmed' }
  | { id: string; status: 'rejected' | 'unknown'; error: string };

interface InFlight {
  returned: boolean;
  settle: (outcome: PublishOutcome) => void;
}

/**
 * Publishes events to the exchange with `mandatory` and publisher confirms,
 * reporting an outcome per message (research R4, R5). Concurrent calls never
 * mix results: each message waits for its own confirm callback.
 */
@Injectable()
export class EventPublisher implements OnApplicationShutdown {
  private readonly logger = new Logger(EventPublisher.name);
  private readonly inFlight = new Map<string, InFlight>();
  private readonly channel: ManagedChannel;
  private readonly confirmTimeoutMs: number;

  constructor(
    private readonly connection: RabbitMqConnection,
    options: { confirmTimeoutMs?: number; openTimeoutMs?: number } = {},
  ) {
    this.confirmTimeoutMs =
      options.confirmTimeoutMs ?? PUBLISH_CONFIRM_TIMEOUT_MS;
    this.channel = new ManagedChannel({
      name: 'publisher',
      logger: this.logger,
      openTimeoutMs: options.openTimeoutMs,
      open: () => this.connection.channelModel.createConfirmChannel(),
      setup: async (channel) => {
        await assertTopology(channel);
        channel.on('return', (message: Message) => this.onReturn(message));
      },
    });
  }

  async publish(events: readonly OutgoingEvent[]): Promise<PublishOutcome[]> {
    if (events.length === 0) return [];
    let channel: ConfirmChannel;
    try {
      if (!this.connection.isConnected())
        throw new Error('broker not connected');
      channel = await this.channel.get();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return events.map((e) => ({
        id: e.id,
        status: 'unknown',
        error: message,
      }));
    }
    return Promise.all(events.map((event) => this.publishOne(channel, event)));
  }

  private publishOne(
    channel: ConfirmChannel,
    event: OutgoingEvent,
  ): Promise<PublishOutcome> {
    return new Promise<PublishOutcome>((resolve) => {
      let done = false;
      const timer = setTimeout(
        () =>
          settle({
            id: event.id,
            status: 'unknown',
            error: 'no confirm in time',
          }),
        this.confirmTimeoutMs,
      );
      timer.unref();
      const entry: InFlight = { returned: false, settle: (o) => settle(o) };
      const settle = (outcome: PublishOutcome) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (this.inFlight.get(event.id) === entry)
          this.inFlight.delete(event.id);
        resolve(outcome);
      };
      this.inFlight.set(event.id, entry);
      try {
        channel.publish(
          EVENTS_EXCHANGE,
          event.type,
          event.body,
          {
            mandatory: true,
            persistent: true,
            messageId: event.id,
            type: event.type,
            contentType: 'application/json',
            timestamp: Math.floor(event.occurredAt.getTime() / 1000),
            ...(event.correlationId
              ? { correlationId: event.correlationId }
              : {}),
          },
          (error: unknown) => {
            if (error) {
              // amqplib calls back with "message nacked" for a nack, and with
              // "channel closed" for every message still unconfirmed on close.
              const nacked =
                error instanceof Error && error.message === 'message nacked';
              settle({
                id: event.id,
                status: nacked ? 'rejected' : 'unknown',
                error: nacked
                  ? 'nacked by the broker'
                  : 'channel closed before the confirm',
              });
            } else if (entry.returned) {
              settle({
                id: event.id,
                status: 'rejected',
                error: 'NO_ROUTE: no queue is bound for this type',
              });
            } else {
              settle({ id: event.id, status: 'confirmed' });
            }
          },
        );
      } catch (error) {
        settle({
          id: event.id,
          status: 'unknown',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /** A mandatory message no queue took: the broker sends it back before its confirm. */
  private onReturn(message: Message): void {
    const id = message.properties.messageId as string | undefined;
    const entry = id ? this.inFlight.get(id) : undefined;
    if (entry) entry.returned = true;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.channel.stop();
  }
}
