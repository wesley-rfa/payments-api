import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { testEnv } from './support/create-test-app.js';
import { type SpawnedApp, spawnApp } from './support/spawn-app.js';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startApp(
  env: Record<string, string>,
): Promise<{ app: SpawnedApp; base: string }> {
  const port = await freePort();
  const app = spawnApp(
    testEnv({ PORT: String(port), LOG_LEVEL: 'info', ...env }),
  );
  const base = `http://127.0.0.1:${port}`;
  await vi.waitFor(
    async () => {
      const res = await fetch(`${base}/health/ready`);
      expect(res.status).toBe(200);
    },
    { timeout: 20_000, interval: 200 },
  );
  return { app, base };
}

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
