import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { RabbitMqConnection } from './rabbitmq.connection.js';

@Injectable()
export class RabbitMqHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    private readonly connection: RabbitMqConnection,
  ) {}

  /**
   * Down when disconnected, or when the broker does not open a channel within
   * the timeout: a frozen broker keeps the TCP connection open, so the
   * connection state alone would report it up until heartbeats expire.
   */
  isHealthy(key = 'broker') {
    return this.health
      .check(key)
      .attempt(async () => {
        if (!this.connection.isConnected())
          throw new Error('Broker is not connected');
        const opening = this.connection.channelModel.createChannel();
        // Close the channel whenever it opens, even after the check timed out.
        opening.then((channel) => channel.close()).catch(() => undefined);
        await opening.catch(() => {
          throw new Error('Broker is unreachable');
        });
      })
      .withTimeout('1s');
  }
}
