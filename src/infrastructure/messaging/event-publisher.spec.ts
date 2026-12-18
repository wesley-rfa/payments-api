import type { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import { EventPublisher, type OutgoingEvent } from './event-publisher.js';
import { FakeChannel } from './testing/fake-channel.spec-helper.js';
import { EVENTS_EXCHANGE } from './topology.js';

const event = (
  id: string,
  extra: Partial<OutgoingEvent> = {},
): OutgoingEvent => ({
  id,
  type: 'payment.created',
  body: Buffer.from(`{"id":"${id}"}`),
  correlationId: 'req-1',
  occurredAt: new Date('2026-12-18T10:00:00.000Z'),
  ...extra,
});

function setup(connected = true) {
  const channel = new FakeChannel();
  const connection = {
    isConnected: () => connected,
    channelModel: { createConfirmChannel: vi.fn().mockResolvedValue(channel) },
  } as unknown as RabbitMqConnection;
  const publisher = new EventPublisher(connection, { confirmTimeoutMs: 30 });
  return { channel, publisher };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i += 1)
    await new Promise((resolve) => setImmediate(resolve));
};

describe('EventPublisher', () => {
  it('publishes persistent, mandatory messages with their ids and correlation id', async () => {
    const { channel, publisher } = setup();
    const result = publisher.publish([event('e1')]);
    await until(() => channel.published.length === 1);
    const [call] = channel.published;
    expect(call).toMatchObject({
      exchange: EVENTS_EXCHANGE,
      routingKey: 'payment.created',
      options: {
        mandatory: true,
        persistent: true,
        messageId: 'e1',
        type: 'payment.created',
        contentType: 'application/json',
        correlationId: 'req-1',
        timestamp: 1_797_588_000,
      },
    });
    call!.callback(null);
    await expect(result).resolves.toEqual([{ id: 'e1', status: 'confirmed' }]);
  });

  it('omits the correlation id when there is none', async () => {
    const { channel, publisher } = setup();
    const result = publisher.publish([event('e1', { correlationId: null })]);
    await until(() => channel.published.length === 1);
    expect(channel.published[0]!.options).not.toHaveProperty('correlationId');
    channel.published[0]!.callback(null);
    await result;
  });

  it('reports an outcome per message: confirmed, nacked and returned', async () => {
    const { channel, publisher } = setup();
    const result = publisher.publish([
      event('ok'),
      event('nack'),
      event('lost'),
    ]);
    await until(() => channel.published.length === 3);
    const [ok, nack, lost] = channel.published;
    channel.emit('return', { properties: { messageId: 'lost' } });
    lost!.callback(null);
    nack!.callback(new Error('message nacked'));
    ok!.callback(null);
    await expect(result).resolves.toEqual([
      { id: 'ok', status: 'confirmed' },
      { id: 'nack', status: 'rejected', error: 'nacked by the broker' },
      {
        id: 'lost',
        status: 'rejected',
        error: expect.stringContaining('NO_ROUTE'),
      },
    ]);
  });

  it('reports unknown, not rejected, when the channel closes before the confirm', async () => {
    const { channel, publisher } = setup();
    const result = publisher.publish([event('e1')]);
    await until(() => channel.published.length === 1);
    channel.breakChannel();
    await expect(result).resolves.toEqual([
      {
        id: 'e1',
        status: 'unknown',
        error: 'channel closed before the confirm',
      },
    ]);
  });

  it('reports unknown when no confirm arrives in time', async () => {
    const { publisher } = setup();
    await expect(publisher.publish([event('e1')])).resolves.toEqual([
      { id: 'e1', status: 'unknown', error: 'no confirm in time' },
    ]);
  });

  it('reports unknown without opening a channel while disconnected', async () => {
    const { channel, publisher } = setup(false);
    await expect(publisher.publish([event('e1')])).resolves.toEqual([
      { id: 'e1', status: 'unknown', error: 'broker not connected' },
    ]);
    expect(channel.published).toHaveLength(0);
  });

  it('keeps concurrent calls apart', async () => {
    const { channel, publisher } = setup();
    const a = publisher.publish([event('a')]);
    const b = publisher.publish([event('b')]);
    await until(() => channel.published.length === 2);
    channel.published[1]!.callback(new Error('message nacked'));
    channel.published[0]!.callback(null);
    await expect(a).resolves.toEqual([{ id: 'a', status: 'confirmed' }]);
    await expect(b).resolves.toMatchObject([{ id: 'b', status: 'rejected' }]);
  });

  it('declares the topology on the channel it opens', async () => {
    const { channel, publisher } = setup();
    const result = publisher.publish([event('e1')]);
    await until(() => channel.published.length === 1);
    expect(channel.assertExchange).toHaveBeenCalled();
    channel.published[0]!.callback(null);
    await result;
  });
});
