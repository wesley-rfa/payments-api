import {
  type Channel,
  type ChannelModel,
  connect,
  type ConsumeMessage,
} from 'amqplib';
import { EVENTS_EXCHANGE } from '../../src/infrastructure/messaging/topology.js';

export interface TappedMessage {
  body: Record<string, unknown>;
  properties: ConsumeMessage['properties'];
  routingKey: string;
  receivedAt: number;
}

export interface EventTap {
  messages: TappedMessage[];
  /** Messages whose body is about the given payment, in arrival order. */
  forPayment(paymentId: string): TappedMessage[];
  /** Publishes raw bytes to the events exchange, as a duplicate or a bad message would arrive. */
  publish(
    routingKey: string,
    body: Buffer | object,
    properties?: Record<string, unknown>,
  ): Promise<void>;
  close(): Promise<void>;
}

/**
 * A private queue bound to the events exchange that records every message it
 * receives, to observe what the relay published (research R9). Binds only
 * `payment.#` by default, so unknown types still find no queue.
 */
export async function openEventTap(
  rabbitmqUrl: string,
  patterns: readonly string[] = ['payment.#'],
): Promise<EventTap> {
  const model: ChannelModel = await connect(rabbitmqUrl);
  const channel: Channel = await model.createChannel();
  const confirm = await model.createConfirmChannel();
  await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
  const { queue } = await channel.assertQueue('', {
    exclusive: true,
    autoDelete: true,
  });
  for (const pattern of patterns)
    await channel.bindQueue(queue, EVENTS_EXCHANGE, pattern);
  const messages: TappedMessage[] = [];
  await channel.consume(
    queue,
    (message) => {
      if (!message) return;
      messages.push({
        body: JSON.parse(message.content.toString()) as Record<string, unknown>,
        properties: message.properties,
        routingKey: message.fields.routingKey,
        receivedAt: Date.now(),
      });
    },
    { noAck: true },
  );
  return {
    messages,
    forPayment: (paymentId) =>
      messages.filter((m) => m.body.paymentId === paymentId),
    publish: async (routingKey, body, properties = {}) => {
      const content = Buffer.isBuffer(body)
        ? body
        : Buffer.from(JSON.stringify(body));
      confirm.publish(EVENTS_EXCHANGE, routingKey, content, {
        persistent: true,
        contentType: 'application/json',
        ...properties,
      });
      await confirm.waitForConfirms();
    },
    close: async () => {
      await model.close().catch(() => undefined);
    },
  };
}
