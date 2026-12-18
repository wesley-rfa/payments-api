import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { RabbitMqConnection } from './rabbitmq.connection.js';

@Injectable()
export class RabbitMqHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    private readonly connection: RabbitMqConnection,
  ) {}

  /** Up while the connection is open; amqplib reports a lost connection as soon as it notices. */
  isHealthy(key = 'broker') {
    return this.health
      .check(key)
      .attempt(() => {
        if (!this.connection.isConnected())
          throw new Error('Broker is not connected');
      })
      .withTimeout('1s');
  }
}
