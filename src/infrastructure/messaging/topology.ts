import type { Channel } from 'amqplib';

/** The topic exchange every domain event is published to (research R5). */
export const EVENTS_EXCHANGE = 'payments.events';

/** A consumer's queues: its main queue, a delay queue for retries and a dead-letter queue. */
export interface ConsumerTopology {
  name: string;
  /** Routing-key patterns bound to the main queue, for example `payment.*`. */
  patterns: readonly string[];
}

export const retryQueue = (consumer: string) => `${consumer}.retry`;
export const deadLetterQueue = (consumer: string) => `${consumer}.dlq`;

/**
 * Every consumer of the service. Publisher and consumers both declare all of
 * it on each new channel, so an event is never published before the queues
 * that must receive it exist (research R5, review finding H2).
 */
export const PAYMENT_SUMMARY_TOPOLOGY: ConsumerTopology = {
  name: 'payments.summary',
  patterns: ['payment.*'],
};

/** Turns payment and refund events into webhook deliveries (features 005, 006). */
export const WEBHOOK_DISPATCH_TOPOLOGY: ConsumerTopology = {
  name: 'webhooks.dispatch',
  patterns: ['payment.*', 'refund.*'],
};

export const CONSUMERS: readonly ConsumerTopology[] = [
  PAYMENT_SUMMARY_TOPOLOGY,
  WEBHOOK_DISPATCH_TOPOLOGY,
];

/** Declares the exchange and every consumer's queues and bindings (idempotent). */
export async function assertTopology(
  channel: Channel,
  consumers: readonly ConsumerTopology[] = CONSUMERS,
): Promise<void> {
  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  for (const { name, patterns } of consumers) {
    await channel.assertQueue(name, { durable: true });
    for (const pattern of patterns)
      await channel.bindQueue(name, EVENTS_EXCHANGE, pattern);
    // No consumer reads the retry queue: messages wait there for their
    // per-message expiration, then RabbitMQ dead-letters them back to `name`.
    await channel.assertQueue(retryQueue(name), {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': name,
      },
    });
    await channel.assertQueue(deadLetterQueue(name), { durable: true });
  }
}
