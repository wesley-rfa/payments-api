import { EventEmitter } from 'node:events';

export interface PublishedCall {
  exchange: string;
  routingKey: string;
  content: Buffer;
  options: Record<string, unknown>;
  callback: (error: unknown) => void;
}

/** A confirm channel double: records calls; tests answer the confirms. */
export class FakeChannel extends EventEmitter {
  published: PublishedCall[] = [];
  sent: {
    queue: string;
    content: Buffer;
    options: Record<string, unknown>;
    callback: (error: unknown) => void;
  }[] = [];
  assertExchange = vi.fn().mockResolvedValue({});
  assertQueue = vi.fn().mockResolvedValue({});
  bindQueue = vi.fn().mockResolvedValue({});
  prefetch = vi.fn().mockResolvedValue({});
  consume = vi.fn().mockResolvedValue({ consumerTag: 'ctag-1' });
  cancel = vi.fn().mockResolvedValue({});
  ack = vi.fn();
  nack = vi.fn();
  close = vi.fn(() => {
    this.emit('close');
    return Promise.resolve();
  });

  publish(
    exchange: string,
    routingKey: string,
    content: Buffer,
    options: Record<string, unknown>,
    callback: (error: unknown) => void,
  ): boolean {
    this.published.push({ exchange, routingKey, content, options, callback });
    return true;
  }

  sendToQueue(
    queue: string,
    content: Buffer,
    options: Record<string, unknown>,
    callback: (error: unknown) => void,
  ): boolean {
    this.sent.push({ queue, content, options, callback });
    return true;
  }

  /** Simulates the broker closing the channel: unconfirmed callbacks fail. */
  breakChannel(): void {
    for (const call of this.published)
      call.callback(new Error('channel closed'));
    this.emit('close');
  }
}
