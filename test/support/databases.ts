import { PrismaPg } from '@prisma/adapter-pg';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { inject } from 'vitest';
import { PrismaClient } from '../../src/generated/prisma/client.js';

const ROOT = join(import.meta.dirname, '..', '..');
export const MIGRATIONS = join(ROOT, 'prisma', 'migrations');

/** The committed migration folders, oldest first. */
export async function migrationFolders(): Promise<string[]> {
  return (await readdir(MIGRATIONS)).filter((f) => /^\d{14}_/.test(f)).sort();
}

/**
 * Creates an empty database on the shared PostgreSQL container, so a test file
 * can own its rows (no other file's relay or consumer sees them).
 */
export async function createDatabase(prefix: string): Promise<string> {
  const name = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const admin = new PrismaClient({
    adapter: new PrismaPg({ connectionString: inject('databaseUrl') }),
  });
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE ${name}`);
  } finally {
    await admin.$disconnect();
  }
  const url = new URL(inject('databaseUrl'));
  url.pathname = `/${name}`;
  return url.toString();
}

/**
 * Applies the given migration folders (all of them by default) to a database,
 * with `prisma migrate deploy` exactly as the compose `migrate` service does.
 */
export async function deployMigrations(
  databaseUrl: string,
  folders?: string[],
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'payments-migrations-'));
  try {
    for (const folder of folders ?? (await migrationFolders())) {
      await cp(join(MIGRATIONS, folder), join(dir, 'migrations', folder), {
        recursive: true,
      });
    }
    await cp(
      join(MIGRATIONS, 'migration_lock.toml'),
      join(dir, 'migrations', 'migration_lock.toml'),
    );
    await cp(join(ROOT, 'prisma', 'schema.prisma'), join(dir, 'schema.prisma'));
    await writeFile(
      join(dir, 'prisma.config.mjs'),
      `export default ${JSON.stringify({
        schema: join(dir, 'schema.prisma'),
        migrations: { path: join(dir, 'migrations') },
        datasource: { url: databaseUrl },
      })};\n`,
    );
    await promisify(execFile)(
      join(ROOT, 'node_modules', '.bin', 'prisma'),
      ['migrate', 'deploy', '--config', join(dir, 'prisma.config.mjs')],
      {
        cwd: ROOT,
        env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: 'true' },
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function clientFor(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
}
