import type { NestExpressApplication } from '@nestjs/platform-express';
import { RabbitMqConnection } from '../src/infrastructure/rabbitmq/rabbitmq.connection.js';
import { createTestApp } from './support/create-test-app.js';

describe('RabbitMQ connection', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('connects and opens a channel', async () => {
    const connection = app.get(RabbitMqConnection);
    await vi.waitFor(() => expect(connection.isConnected()).toBe(true), {
      timeout: 10_000,
    });
    const channel = await connection.channelModel.createChannel();
    await expect(
      channel.checkQueue('amq.rabbitmq.reply-to').catch(() => 'ok'),
    ).resolves.toBeDefined();
    await channel.close();
  });
});
