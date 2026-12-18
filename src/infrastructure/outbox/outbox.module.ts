import { Module } from '@nestjs/common';
import { MessagingModule } from '../messaging/messaging.module.js';
import { OutboxPurgeJob } from './outbox.purge.js';
import { OutboxRelay } from './outbox.relay.js';
import { OutboxRepository } from './outbox.repository.js';

/** The transactional outbox's relay and retention (feature 004). */
@Module({
  imports: [MessagingModule],
  providers: [OutboxRepository, OutboxRelay, OutboxPurgeJob],
  exports: [OutboxRepository, OutboxRelay, OutboxPurgeJob],
})
export class OutboxModule {}
