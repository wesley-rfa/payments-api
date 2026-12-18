import type { Server } from 'node:http';
import { Logger } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';

const SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Graceful shutdown, owned here instead of `enableShutdownHooks()`: Nest's
 * handler re-raises the signal (exit code 143) and removes itself, so a second
 * signal would kill the process mid-drain.
 *
 * On the first signal: start a watchdog (`timeoutMs`), then `app.close(signal)`,
 * which runs, in order, the readiness drain (SIGTERM only), the HTTP server close
 * (in-flight requests finish) and the clients' `onApplicationShutdown`. Exit 0
 * when done, 1 if the watchdog fires first. Later signals are ignored.
 */
export function installShutdown(
  app: INestApplication,
  timeoutMs: number,
): void {
  const logger = new Logger('Shutdown');
  let draining = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (draining) {
      logger.warn(`${signal} received again while shutting down; ignored`);
      return;
    }
    draining = true;
    logger.log(`${signal} received; finishing in-flight requests`);

    const watchdog = setTimeout(() => {
      logger.error(
        `Graceful shutdown took longer than ${timeoutMs} ms: forced shutdown`,
      );
      process.exit(1);
    }, timeoutMs);

    // Keep-alive sockets with no request in flight would hold server.close() open.
    const server = app.getHttpServer() as Server;
    const sweeper = setInterval(() => server.closeIdleConnections(), 100);

    try {
      // The signal reaches the lifecycle hooks: Terminus drains readiness on SIGTERM only.
      await (app as unknown as { close(signal?: string): Promise<void> }).close(
        signal,
      );
      logger.log('Shutdown complete');
      process.exit(0);
    } catch (error) {
      logger.error({ err: error }, 'Shutdown failed');
      process.exit(1);
    } finally {
      clearInterval(sweeper);
      clearTimeout(watchdog);
    }
  };

  for (const signal of SIGNALS) {
    process.on(signal, (received: NodeJS.Signals) => void shutdown(received));
  }
}
