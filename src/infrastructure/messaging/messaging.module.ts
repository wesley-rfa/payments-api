import { Module } from '@nestjs/common';
import { RabbitMqConnection } from '../rabbitmq/rabbitmq.connection.js';
import { EventPublisher } from './event-publisher.js';

/** Publishing and consuming domain events over RabbitMQ (feature 004). */
@Module({
  providers: [
    {
      provide: EventPublisher,
      inject: [RabbitMqConnection],
      useFactory: (connection: RabbitMqConnection) =>
        new EventPublisher(connection),
    },
  ],
  exports: [EventPublisher],
})
export class MessagingModule {}
