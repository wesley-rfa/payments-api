import {
  RabbitMQContainer,
  type StartedRabbitMQContainer,
} from '@testcontainers/rabbitmq';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { RABBITMQ_IMAGE } from '../setup/containers.global-setup.js';
import { createDatabase, deployMigrations } from './databases.js';

export interface IsolatedStack {
  databaseUrl: string;
  rabbitmq: StartedRabbitMQContainer;
  rabbitmqUrl: string;
  /** Env for an app on this stack, with the relay and consumers on and fast. */
  env(overrides?: Record<string, string>): Record<string, string>;
  pauseBroker(): Promise<void>;
  unpauseBroker(): Promise<void>;
  stop(): Promise<void>;
}

const docker = (action: 'pause' | 'unpause', id: string) =>
  promisify(execFile)('docker', [action, id]);

/**
 * A database of its own (migrated) and a RabbitMQ container of its own, for a
 * feature 004 test file (research R9): no other file's relay or consumer can
 * publish its rows or take its messages.
 */
export async function startIsolatedStack(
  prefix: string,
): Promise<IsolatedStack> {
  const [databaseUrl, rabbitmq] = await Promise.all([
    createDatabase(prefix).then(async (url) => {
      await deployMigrations(url);
      return url;
    }),
    new RabbitMQContainer(RABBITMQ_IMAGE).start(),
  ]);
  const rabbitmqUrl = rabbitmq.getAmqpUrl();
  return {
    databaseUrl,
    rabbitmq,
    rabbitmqUrl,
    env: (overrides = {}) => ({
      DATABASE_URL: databaseUrl,
      RABBITMQ_URL: rabbitmqUrl,
      OUTBOX_RELAY_ENABLED: 'true',
      EVENT_CONSUMERS_ENABLED: 'true',
      OUTBOX_POLL_INTERVAL_MS: '20',
      OUTBOX_MAX_BACKOFF_MS: '500',
      CONSUMER_RETRY_BASE_MS: '50',
      ...overrides,
    }),
    pauseBroker: () => docker('pause', rabbitmq.getId()).then(() => undefined),
    unpauseBroker: () =>
      docker('unpause', rabbitmq.getId()).then(() => undefined),
    stop: () => rabbitmq.stop().then(() => undefined),
  };
}
