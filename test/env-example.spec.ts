import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENV_KEYS, validateEnv } from '../src/config/env.schema.js';

const lines = readFileSync(
  join(import.meta.dirname, '..', '.env.example'),
  'utf8',
)
  .split('\n')
  .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
const entries = Object.fromEntries(
  lines.map((line) => line.split(/=(.*)/s).slice(0, 2)),
);

describe('.env.example', () => {
  it('documents exactly the settings the service reads', () => {
    expect(Object.keys(entries).sort()).toEqual([...ENV_KEYS].sort());
  });

  it('contains values that pass validation', () => {
    expect(() => validateEnv(entries)).not.toThrow();
  });
});
