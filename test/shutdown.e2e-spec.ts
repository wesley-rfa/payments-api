import { setTimeout as sleep } from 'node:timers/promises';
import { testEnv } from './support/create-test-app.js';
import { startReadyApp } from './support/spawn-app.js';

const startApp = (env: Record<string, string>) =>
  startReadyApp(testEnv({ LOG_LEVEL: 'info', ...env }));

describe('Graceful shutdown (e2e)', () => {
  it('finishes in-flight requests, refuses new ones, ignores a second signal and exits 0', async () => {
    const { app, base } = await startApp({
      READINESS_DRAIN_MS: '500',
      SHUTDOWN_TIMEOUT_MS: '10000',
    });

    const inFlight = Array.from({ length: 20 }, () =>
      fetch(`${base}/v1/diagnostics/slow?ms=1500&touchDependencies=true`).then(
        (res) => res.status,
      ),
    );
    await sleep(200);
    app.child.kill('SIGTERM');

    // Readiness drain: still accepting, but reporting shutting_down.
    await sleep(100);
    const ready = await fetch(`${base}/health/ready`);
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ status: 'shutting_down' });

    app.child.kill('SIGTERM');

    // After the drain the listener is closed while the slow requests still run.
    await sleep(700);
    await expect(fetch(`${base}/health/live`)).rejects.toThrow();

    expect(await Promise.all(inFlight)).toEqual(Array(20).fill(200));
    expect(await app.exited).toBe(0);
    expect(app.stdout()).toContain('received again while shutting down');
  });

  it('forces exit 1 when draining takes longer than the timeout', async () => {
    const { app, base } = await startApp({
      READINESS_DRAIN_MS: '0',
      SHUTDOWN_TIMEOUT_MS: '1000',
    });

    const stuck = fetch(`${base}/v1/diagnostics/slow?ms=4000`).catch(
      () => 'aborted',
    );
    await sleep(200);
    app.child.kill('SIGTERM');

    expect(await app.exited).toBe(1);
    expect(app.stdout()).toContain('forced shutdown');
    await stuck;
  });
});
