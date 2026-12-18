import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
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
