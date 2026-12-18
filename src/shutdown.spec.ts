import { Logger, type INestApplication } from '@nestjs/common';
import { installShutdown } from './shutdown.js';

function setup(close: () => Promise<void>) {
  const handlers = new Map<string, (signal: NodeJS.Signals) => void>();
  vi.spyOn(process, 'on').mockImplementation(((
    event: string,
    handler: (s: NodeJS.Signals) => void,
  ) => {
    handlers.set(event, handler);
    return process;
  }) as typeof process.on);
  const exit = vi
    .spyOn(process, 'exit')
    .mockImplementation((() => undefined) as never);
  const closeIdleConnections = vi.fn();
  const closeApp = vi.fn(close);
  const app = {
    close: closeApp,
    getHttpServer: () => ({ closeIdleConnections }),
  } as unknown as INestApplication;
  installShutdown(app, 1_000);
  return { handlers, exit, closeApp, closeIdleConnections };
}

describe('installShutdown', () => {
  let errorLog: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    errorLog = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('listens to SIGTERM and SIGINT', () => {
    const { handlers } = setup(async () => undefined);
    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
  });

  it('closes the app with the signal and exits 0', async () => {
    const { handlers, exit, closeApp } = setup(async () => undefined);
    handlers.get('SIGTERM')!('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(closeApp).toHaveBeenCalledWith('SIGTERM');
  });

  it('ignores a second signal while draining', async () => {
    let finish!: () => void;
    const { handlers, exit, closeApp } = setup(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    handlers.get('SIGTERM')!('SIGTERM');
    handlers.get('SIGINT')!('SIGINT');
    expect(closeApp).toHaveBeenCalledTimes(1);
    finish();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('closes idle keep-alive connections while draining', () => {
    const { handlers, closeIdleConnections } = setup(
      () => new Promise<void>(() => undefined),
    );
    handlers.get('SIGTERM')!('SIGTERM');
    vi.advanceTimersByTime(250);
    expect(closeIdleConnections).toHaveBeenCalledTimes(2);
  });

  it('forces exit 1 when the timeout passes', () => {
    const { handlers, exit } = setup(() => new Promise<void>(() => undefined));
    handlers.get('SIGTERM')!('SIGTERM');
    vi.advanceTimersByTime(1_000);
    expect(exit).toHaveBeenCalledWith(1);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('forced shutdown'),
    );
  });

  it('exits 1 when closing fails', async () => {
    const { handlers, exit } = setup(() => Promise.reject(new Error('boom')));
    handlers.get('SIGTERM')!('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
  });
});
