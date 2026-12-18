import type { Logger } from '@nestjs/common';
import { ManagedChannel } from './managed-channel.js';
import { FakeChannel } from './testing/fake-channel.spec-helper.js';

const warn = vi.fn();
const logger = { warn, log: vi.fn() } as unknown as Logger;

function managed(
  options: { reopen?: boolean; open?: () => Promise<FakeChannel> } = {},
) {
  const channels: FakeChannel[] = [];
  const open = vi.fn(
    options.open ??
      (() => {
        const channel = new FakeChannel();
        channels.push(channel);
        return Promise.resolve(channel);
      }),
  );
  const setup = vi.fn().mockResolvedValue(undefined);
  const channel = new ManagedChannel({
    name: 'test',
    logger,
    open: open as never,
    setup,
    reopen: options.reopen,
    openTimeoutMs: 50,
  });
  return { channel, channels, open, setup };
}

describe('ManagedChannel', () => {
  afterEach(() => vi.useRealTimers());

  it('opens once, runs setup and reuses the channel', async () => {
    const { channel, open, setup, channels } = managed();
    const [a, b] = await Promise.all([channel.get(), channel.get()]);
    expect(a).toBe(b);
    expect(open).toHaveBeenCalledTimes(1);
    expect(setup).toHaveBeenCalledWith(channels[0]);
    expect(channel.current()).toBe(channels[0]);
  });

  it('listens to channel errors, so they never crash the process', async () => {
    const { channel } = managed();
    const opened = (await channel.get()) as unknown as FakeChannel;
    expect(opened.listenerCount('error')).toBe(1);
    opened.emit('error', new Error('PRECONDITION_FAILED'));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('PRECONDITION_FAILED'),
    );
  });

  it('fails when opening takes longer than the limit, and closes the late channel', async () => {
    let resolveOpen!: (channel: FakeChannel) => void;
    const late = new FakeChannel();
    const { channel } = managed({
      open: () => new Promise((resolve) => (resolveOpen = resolve)),
    });
    await expect(channel.get()).rejects.toThrow(/took over 50 ms/);
    resolveOpen(late);
    await new Promise((resolve) => setImmediate(resolve));
    expect(late.close).toHaveBeenCalled();
    expect(channel.current()).toBeNull();
  });

  it('opens a new channel on the next get() after a close', async () => {
    const { channel, channels } = managed();
    const first = (await channel.get()) as unknown as FakeChannel;
    first.emit('close');
    expect(channel.current()).toBeNull();
    const second = await channel.get();
    expect(second).toBe(channels[1]);
  });

  it('reopens on its own after an unexpected close when asked to', async () => {
    vi.useFakeTimers();
    const { channel, channels, setup } = managed({ reopen: true });
    const first = (await channel.get()) as unknown as FakeChannel;
    first.emit('close');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(channels).toHaveLength(2);
    expect(setup).toHaveBeenCalledTimes(2);
    expect(channel.current()).toBe(channels[1]);
  });

  it('keeps retrying with a growing delay while reopening fails', async () => {
    vi.useFakeTimers();
    let fail = true;
    const channels: FakeChannel[] = [];
    const { channel, open } = managed({
      reopen: true,
      open: () => {
        if (fail) return Promise.reject(new Error('no connection'));
        const c = new FakeChannel();
        channels.push(c);
        return Promise.resolve(c);
      },
    });
    channel.scheduleReopen();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(open).toHaveBeenCalledTimes(1);
    fail = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(open).toHaveBeenCalledTimes(2);
    expect(channel.current()).toBe(channels[0]);
  });

  it('stop() closes the channel and prevents reopening', async () => {
    vi.useFakeTimers();
    const { channel, channels } = managed({ reopen: true });
    const first = (await channel.get()) as unknown as FakeChannel;
    await channel.stop();
    expect(first.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(channels).toHaveLength(1);
    await expect(channel.get()).rejects.toThrow('channel stopped');
  });
});
