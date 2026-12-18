import {
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { connect, type RecoveringChannelModel } from 'amqplib';
import { AppConfigService } from '../../config/app-config.service.js';

/** Reconnect policy: exponential backoff from 200 ms, capped at 10 s, with jitter, forever. */
export const RABBITMQ_RECOVERY = {
  initialDelay: 200,
  maxDelay: 10_000,
  factor: 2,
  jitter: 0.2,
  waitForConnect: false,
} as const;

type ConnectFn = typeof connect;

/**
 * Owns the single RabbitMQ connection. It uses amqplib's built-in recovery, so
 * the app starts even when the broker is down, and reconnects with backoff
 * after an outage. `isConnected()` feeds the readiness check.
 */
@Injectable()
export class RabbitMqConnection implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RabbitMqConnection.name);
  private model?: RecoveringChannelModel;
  private connected = false;

  constructor(
    private readonly config: AppConfigService,
    private readonly connectFn: ConnectFn = connect,
  ) {}

  async onModuleInit(): Promise<void> {
    this.model = await this.connectFn(this.config.get('RABBITMQ_URL'), {
      timeout: 2_000,
      recovery: RABBITMQ_RECOVERY,
    });
    this.model.on('connect', () => {
      this.connected = true;
      this.logger.log('RabbitMQ connected');
    });
    this.model.on('disconnect', (error: Error) => {
      this.connected = false;
      this.logger.warn(`RabbitMQ disconnected: ${error.message}`);
    });
    this.model.on('connect-failed', (error: Error) => {
      this.logger.warn(`RabbitMQ connection attempt failed: ${error.message}`);
    });
    // Without a listener, an 'error' event would crash the process.
    this.model.on('error', (error: Error) =>
      this.logger.warn(`RabbitMQ error: ${error.message}`),
    );
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** The recovering connection, for features that open channels (004, 005). */
  get channelModel(): RecoveringChannelModel {
    if (!this.model) throw new Error('RabbitMQ connection not initialized');
    return this.model;
  }

  async onApplicationShutdown(): Promise<void> {
    this.connected = false;
    await this.model?.close().catch(() => undefined);
  }
}
