import { EventEmitter } from 'node:events';
import type { AppConfigService } from '../../config/app-config.service.js';
import {
  RABBITMQ_RECOVERY,
  RabbitMqConnection,
} from './rabbitmq.connection.js';

class FakeModel extends EventEmitter {
  close = vi.fn().mockResolvedValue(undefined);
}

function setup() {
  const model = new FakeModel();
  const connectFn = vi.fn().mockResolvedValue(model);
  const config = {
    get: () => 'amqp://localhost:5673',
  } as unknown as AppConfigService;
  const connection = new RabbitMqConnection(config, connectFn as never);
  return { model, connectFn, connection };
}

describe('RabbitMqConnection', () => {
  it('connects with recovery enabled and does not wait for the broker', async () => {
    const { connectFn, connection } = setup();
    await connection.onModuleInit();
    expect(connectFn).toHaveBeenCalledWith('amqp://localhost:5673', {
      timeout: 2_000,
      recovery: RABBITMQ_RECOVERY,
    });
    expect(RABBITMQ_RECOVERY.waitForConnect).toBe(false);
  });

  it('tracks connect and disconnect events', async () => {
    const { model, connection } = setup();
    await connection.onModuleInit();
    expect(connection.isConnected()).toBe(false);
    model.emit('connect');
    expect(connection.isConnected()).toBe(true);
    model.emit('disconnect', new Error('broker gone'));
    expect(connection.isConnected()).toBe(false);
  });

  it('survives error events', async () => {
    const { model, connection } = setup();
    await connection.onModuleInit();
    expect(() => model.emit('error', new Error('boom'))).not.toThrow();
  });

  it('closes the connection on shutdown', async () => {
    const { model, connection } = setup();
    await connection.onModuleInit();
    model.emit('connect');
    await connection.onApplicationShutdown();
    expect(model.close).toHaveBeenCalledOnce();
    expect(connection.isConnected()).toBe(false);
  });
});
