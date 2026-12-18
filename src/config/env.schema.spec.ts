import { ConfigValidationError, ENV_KEYS, validateEnv } from './env.schema.js';

const valid = {
  DATABASE_URL: 'postgresql://app:s3cret-db@localhost:5434/payments',
  REDIS_URL: 'redis://:s3cret-redis@localhost:6381',
  RABBITMQ_URL: 'amqp://app:s3cret-mq@localhost:5673',
  OPERATOR_API_KEY: 'op-s3cret-0123456789abcdefghijklmnop',
};

function problemsOf(raw: Record<string, unknown>): ConfigValidationError {
  try {
    validateEnv(raw);
  } catch (error) {
    if (error instanceof ConfigValidationError) return error;
    throw error;
  }
  throw new Error('expected validateEnv to throw');
}

describe('validateEnv', () => {
  it('applies defaults to optional settings', () => {
    expect(validateEnv(valid)).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3100,
      BODY_LIMIT_KB: 100,
      SHUTDOWN_TIMEOUT_MS: 10_000,
      READINESS_DRAIN_MS: 1_000,
      LOG_LEVEL: 'info',
      LOG_PRETTY: false,
      RATE_LIMIT_PER_MINUTE: 100,
      AUTH_FAILURE_LIMIT_PER_MINUTE: 20,
      TRUST_PROXY: 0,
    });
  });

  it('coerces numeric and boolean strings', () => {
    const env = validateEnv({ ...valid, PORT: '8080', LOG_PRETTY: 'true' });
    expect(env.PORT).toBe(8080);
    expect(env.LOG_PRETTY).toBe(true);
  });

  it('reports a missing required setting by name', () => {
    const { problems } = problemsOf({ ...valid, DATABASE_URL: undefined });
    expect(problems).toEqual([{ name: 'DATABASE_URL', reason: 'is required' }]);
  });

  it('treats empty values as missing', () => {
    const { problems } = problemsOf({ ...valid, REDIS_URL: '  ' });
    expect(problems).toEqual([{ name: 'REDIS_URL', reason: 'is required' }]);
  });

  it('lists every invalid setting at once', () => {
    const { problems, message } = problemsOf({
      DATABASE_URL: 'mysql://nope',
      PORT: 'abc',
      NODE_ENV: 'staging',
    });
    expect(problems.map((p) => p.name).sort()).toEqual(
      [
        'DATABASE_URL',
        'NODE_ENV',
        'OPERATOR_API_KEY',
        'PORT',
        'RABBITMQ_URL',
        'REDIS_URL',
      ].sort(),
    );
    expect(message).toContain('6 problems');
  });

  it('lists all required settings when the configuration is empty', () => {
    const { problems } = problemsOf({});
    expect(problems.map((p) => p.name)).toEqual([
      'DATABASE_URL',
      'REDIS_URL',
      'RABBITMQ_URL',
      'OPERATOR_API_KEY',
    ]);
  });

  it('rejects an operator key shorter than 32 characters without echoing it', () => {
    const { problems, message } = problemsOf({
      ...valid,
      OPERATOR_API_KEY: 'short-op-key',
    });
    expect(problems).toEqual([
      { name: 'OPERATOR_API_KEY', reason: 'must be at least 32 characters' },
    ]);
    expect(message).not.toContain('short-op-key');
  });

  it('bounds the rate limits', () => {
    const { problems } = problemsOf({
      ...valid,
      RATE_LIMIT_PER_MINUTE: '0',
      AUTH_FAILURE_LIMIT_PER_MINUTE: '10001',
    });
    expect(problems).toEqual([
      { name: 'RATE_LIMIT_PER_MINUTE', reason: 'must be at least 1' },
      {
        name: 'AUTH_FAILURE_LIMIT_PER_MINUTE',
        reason: 'must be at most 10000',
      },
    ]);
  });

  it('never includes setting values in the error', () => {
    const { message } = problemsOf({
      ...valid,
      REDIS_URL: 'http://:leaked-password@host',
      PORT: '99999',
    });
    expect(message).not.toContain('leaked-password');
    expect(message).not.toContain('99999');
    expect(message).toContain('REDIS_URL');
    expect(message).toContain('PORT');
  });

  it('requires the readiness drain to be shorter than the shutdown timeout', () => {
    const { problems } = problemsOf({
      ...valid,
      READINESS_DRAIN_MS: '5000',
      SHUTDOWN_TIMEOUT_MS: '5000',
    });
    expect(problems).toEqual([
      {
        name: 'READINESS_DRAIN_MS',
        reason: 'must be lower than SHUTDOWN_TIMEOUT_MS',
      },
    ]);
  });

  it('reports the drain/timeout rule together with other problems', () => {
    const { problems } = problemsOf({
      ...valid,
      DATABASE_URL: undefined,
      READINESS_DRAIN_MS: '20000',
      SHUTDOWN_TIMEOUT_MS: '10000',
    });
    expect(problems.map((p) => p.name).sort()).toEqual([
      'DATABASE_URL',
      'READINESS_DRAIN_MS',
    ]);
  });

  it('exposes the full list of setting names', () => {
    expect(ENV_KEYS).toContain('DATABASE_URL');
    expect(ENV_KEYS).toHaveLength(14);
  });
});
