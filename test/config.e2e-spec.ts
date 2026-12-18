import { spawnApp } from './support/spawn-app.js';
import { testEnv } from './support/create-test-app.js';

describe('Startup with invalid configuration (e2e)', () => {
  it('exits with code 1 and names every invalid setting', async () => {
    const { DATABASE_URL: _omitted, ...env } = testEnv({ PORT: 'abc' });
    const app = spawnApp(env);
    expect(await app.exited).toBe(1);
    expect(app.stderr()).toContain('DATABASE_URL: is required');
    expect(app.stderr()).toContain('PORT: must be a number');
  });

  it('does not print secret values', async () => {
    const app = spawnApp(
      testEnv({
        REDIS_URL: 'http://:super-secret-pass@cache:6379',
        PORT: 'abc',
      }),
    );
    expect(await app.exited).toBe(1);
    expect(app.stderr()).toContain('REDIS_URL');
    expect(app.stderr() + app.stdout()).not.toContain('super-secret-pass');
  });

  it('lists all required settings when they are empty', async () => {
    const app = spawnApp({ DATABASE_URL: '', REDIS_URL: '', RABBITMQ_URL: '' });
    expect(await app.exited).toBe(1);
    for (const name of ['DATABASE_URL', 'REDIS_URL', 'RABBITMQ_URL']) {
      expect(app.stderr()).toContain(`${name}: is required`);
    }
    expect(app.stderr()).not.toMatch(/\n\s+at /);
  });
});
