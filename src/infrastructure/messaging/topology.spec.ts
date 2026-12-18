import { FakeChannel } from './testing/fake-channel.spec-helper.js';
import {
  assertTopology,
  deadLetterQueue,
  EVENTS_EXCHANGE,
  retryQueue,
} from './topology.js';

describe('assertTopology', () => {
  it('declares the exchange and each consumer’s queues, retry and DLQ', async () => {
    const channel = new FakeChannel();
    await assertTopology(channel as never, [
      { name: 'c1', patterns: ['payment.*', 'refund.*'] },
    ]);
    expect(channel.assertExchange).toHaveBeenCalledWith(
      EVENTS_EXCHANGE,
      'topic',
      {
        durable: true,
      },
    );
    expect(channel.assertQueue).toHaveBeenCalledWith('c1', { durable: true });
    expect(channel.bindQueue).toHaveBeenCalledWith(
      'c1',
      EVENTS_EXCHANGE,
      'payment.*',
    );
    expect(channel.bindQueue).toHaveBeenCalledWith(
      'c1',
      EVENTS_EXCHANGE,
      'refund.*',
    );
    expect(channel.assertQueue).toHaveBeenCalledWith(retryQueue('c1'), {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': 'c1',
      },
    });
    expect(channel.assertQueue).toHaveBeenCalledWith(deadLetterQueue('c1'), {
      durable: true,
    });
    expect(retryQueue('c1')).toBe('c1.retry');
    expect(deadLetterQueue('c1')).toBe('c1.dlq');
  });
});
