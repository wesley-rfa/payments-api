import type { Logger } from '@nestjs/common';
import type { ConfirmChannel } from 'amqplib';

export const CHANNEL_OPEN_TIMEOUT_MS = 5_000;
const REOPEN_FIRST_DELAY_MS = 1_000;
const REOPEN_MAX_DELAY_MS = 30_000;

export interface ManagedChannelOptions {
  name: string;
  open: () => Promise<ConfirmChannel>;
  /** Runs on every new channel before it is used (topology, prefetch, consume). */
  setup: (channel: ConfirmChannel) => Promise<void>;
  logger: Logger;
  /** Reopen on its own after an unexpected close (consumers); default false. */
  reopen?: boolean;
  openTimeoutMs?: number;
}

/**
 * One confirm channel that can be lost and opened again (research R5, review
 * finding H3): opening has a time limit, `error` and `close` are always
 * listened to (an unhandled `error` would crash the process), and after an
 * unexpected close the channel is reopened with a growing delay unless stopped.
 */
export class ManagedChannel {
  private channel: ConfirmChannel | null = null;
  private opening: Promise<ConfirmChannel> | null = null;
  private stopped = false;
  private reopenTimer: NodeJS.Timeout | null = null;
  private reopenDelay = REOPEN_FIRST_DELAY_MS;

  constructor(private readonly options: ManagedChannelOptions) {}

  /** The open channel, or null. */
  current(): ConfirmChannel | null {
    return this.channel;
  }

  /** The open channel, opening one if needed. Rejects when it cannot open in time. */
  get(): Promise<ConfirmChannel> {
    if (this.stopped) return Promise.reject(new Error('channel stopped'));
    if (this.channel) return Promise.resolve(this.channel);
    this.opening ??= this.openNow().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async openNow(): Promise<ConfirmChannel> {
    const { open, setup, logger, name } = this.options;
    const limit = this.options.openTimeoutMs ?? CHANNEL_OPEN_TIMEOUT_MS;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const pending = open();
    // A channel that arrives after the time limit is not used: close it.
    void pending.then(
      (late) => {
        if (timedOut) void late.close().catch(() => undefined);
      },
      () => undefined,
    );
    const channel = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(
            new Error(`opening the ${name} channel took over ${limit} ms`),
          );
        }, limit);
        timer.unref();
      }),
    ]).finally(() => clearTimeout(timer));
    channel.on('error', (error: Error) =>
      logger.warn(`RabbitMQ ${name} channel error: ${error.message}`),
    );
    channel.on('close', () => this.onClose(channel));
    try {
      await setup(channel);
    } catch (error) {
      await channel.close().catch(() => undefined);
      throw error;
    }
    if (this.stopped) {
      await channel.close().catch(() => undefined);
      throw new Error('channel stopped');
    }
    this.channel = channel;
    this.reopenDelay = REOPEN_FIRST_DELAY_MS;
    return channel;
  }

  private onClose(channel: ConfirmChannel): void {
    if (this.channel !== channel) return;
    this.channel = null;
    if (this.stopped || !this.options.reopen) return;
    this.options.logger.warn(
      `RabbitMQ ${this.options.name} channel closed; reopening`,
    );
    this.scheduleReopen();
  }

  /** Opens again after a growing delay, until it works or the channel is stopped. */
  scheduleReopen(): void {
    if (this.stopped || this.reopenTimer) return;
    const delay = this.reopenDelay;
    this.reopenDelay = Math.min(delay * 2, REOPEN_MAX_DELAY_MS);
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null;
      if (this.stopped || this.channel) return;
      this.get().catch((error: unknown) => {
        this.options.logger.warn(
          `RabbitMQ ${this.options.name} channel could not reopen: ${error instanceof Error ? error.message : String(error)}`,
        );
        this.scheduleReopen();
      });
    }, delay);
    this.reopenTimer.unref();
  }

  /** Stops reopening and closes the channel. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reopenTimer) clearTimeout(this.reopenTimer);
    this.reopenTimer = null;
    const channel = this.channel;
    this.channel = null;
    await channel?.close().catch(() => undefined);
  }
}
