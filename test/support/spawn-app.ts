import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MAIN_JS = join(import.meta.dirname, '..', '..', 'dist', 'main.js');

export interface SpawnedApp {
  child: ChildProcess;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
}

/**
 * Runs the compiled app as a real process, with exactly the given environment
 * and a temporary working directory (so a developer's .env is never read).
 */
export function spawnApp(env: Record<string, string>): SpawnedApp {
  let out = '';
  let err = '';
  const child = spawn(process.execPath, [MAIN_JS], {
    cwd: mkdtempSync(join(tmpdir(), 'payments-api-')),
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => (err += chunk.toString()));
  const exited = new Promise<number | null>((resolve) =>
    child.on('exit', (code) => resolve(code)),
  );
  return { child, stdout: () => out, stderr: () => err, exited };
}

/** A TCP port that is free right now. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Spawns the app on a free port and waits until readiness answers 200. */
export async function startReadyApp(
  env: Record<string, string>,
): Promise<{ app: SpawnedApp; base: string }> {
  const port = await freePort();
  const app = spawnApp({ ...env, PORT: String(port) });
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
