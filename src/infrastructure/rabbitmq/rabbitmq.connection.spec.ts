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

  describe('onConnected', () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    it('runs after the first connect and after every reconnect', async () => {
      const { model, connection } = setup();
      await connection.onModuleInit();
      const listener = vi.fn();
      connection.onConnected(listener);
      await flush();
      expect(listener).not.toHaveBeenCalled();
      model.emit('connect');
      await flush();
      model.emit('disconnect', new Error('gone'));
      model.emit('connect');
      await flush();
      expect(listener).toHaveBeenCalledTimes(2);
    });

    it('runs at once when already connected', async () => {
      const { model, connection } = setup();
      await connection.onModuleInit();
      model.emit('connect');
      const listener = vi.fn();
      connection.onConnected(listener);
      await flush();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('logs a failing listener instead of throwing', async () => {
      const { model, connection } = setup();
      await connection.onModuleInit();
      const warn = vi
        .spyOn(
          (connection as unknown as { logger: { warn: () => void } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);
      connection.onConnected(() => Promise.reject(new Error('setup broke')));
      model.emit('connect');
      await flush();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('setup broke'));
    });

    it('stops calling a listener after unsubscribing', async () => {
      const { model, connection } = setup();
      await connection.onModuleInit();
      const listener = vi.fn();
      const off = connection.onConnected(listener);
      off();
      model.emit('connect');
      await flush();
      expect(listener).not.toHaveBeenCalled();
    });
  });
});
