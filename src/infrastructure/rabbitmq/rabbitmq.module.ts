import { Global, Module } from '@nestjs/common';
import { connect } from 'amqplib';
import { AppConfigService } from '../../config/app-config.service.js';
import { RabbitMqConnection } from './rabbitmq.connection.js';

@Global()
@Module({
  providers: [
    {
      provide: RabbitMqConnection,
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) =>
        new RabbitMqConnection(config, connect),
    },
  ],
  exports: [RabbitMqConnection],
})
export class RabbitMqModule {}
