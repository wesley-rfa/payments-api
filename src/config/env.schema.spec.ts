import {
  ConfigValidationError,
  ENV_KEYS,
  EXAMPLE_WEBHOOK_SECRET_KEY,
  validateEnv,
} from './env.schema.js';

const valid = {
  DATABASE_URL: 'postgresql://app:s3cret-db@localhost:5434/payments',
  REDIS_URL: 'redis://:s3cret-redis@localhost:6381',
  RABBITMQ_URL: 'amqp://app:s3cret-mq@localhost:5673',
  OPERATOR_API_KEY: 'op-s3cret-0123456789abcdefghijklmnop',
  WEBHOOK_SECRET_KEY: Buffer.alloc(32, 7).toString('base64'),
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
      SHUTDOWN_TIMEOUT_MS: 20_000,
      READINESS_DRAIN_MS: 1_000,
      LOG_LEVEL: 'info',
      LOG_PRETTY: false,
      RATE_LIMIT_PER_MINUTE: 100,
      AUTH_FAILURE_LIMIT_PER_MINUTE: 20,
      TRUST_PROXY: 0,
      DATABASE_POOL_MAX: 10,
      PROVIDER_TIMEOUT_MS: 2_000,
      PROVIDER_MAX_RETRIES: 2,
      FAKE_PROVIDER_LATENCY_MS: 50,
      OUTBOX_RELAY_ENABLED: true,
      OUTBOX_POLL_INTERVAL_MS: 500,
      OUTBOX_BATCH_SIZE: 100,
      OUTBOX_MAX_BACKOFF_MS: 60_000,
      EVENT_CONSUMERS_ENABLED: true,
      CONSUMER_PREFETCH: 2,
      CONSUMER_MAX_ATTEMPTS: 5,
      CONSUMER_RETRY_BASE_MS: 1_000,
    });
  });

  it('turns the relay and the consumers off with "false"', () => {
    const env = validateEnv({
      ...valid,
      OUTBOX_RELAY_ENABLED: 'false',
      EVENT_CONSUMERS_ENABLED: 'false',
    });
    expect(env.OUTBOX_RELAY_ENABLED).toBe(false);
    expect(env.EVENT_CONSUMERS_ENABLED).toBe(false);
  });

  it.each([
    ['OUTBOX_RELAY_ENABLED', 'yes'],
    ['OUTBOX_POLL_INTERVAL_MS', '10'],
    ['OUTBOX_BATCH_SIZE', '0'],
    ['OUTBOX_BATCH_SIZE', '1001'],
    ['OUTBOX_MAX_BACKOFF_MS', '50'],
    ['CONSUMER_PREFETCH', '0'],
    ['CONSUMER_MAX_ATTEMPTS', '21'],
    ['CONSUMER_RETRY_BASE_MS', '5'],
  ])('bounds the event setting %s (%s)', (name, value) => {
    expect(
      problemsOf({ ...valid, [name]: value }).problems.map((p) => p.name),
    ).toEqual([name]);
  });

  it('keeps the provider time budget inside the transition transaction', () => {
    expect(
      validateEnv({
        ...valid,
        PROVIDER_TIMEOUT_MS: '3800',
        PROVIDER_MAX_RETRIES: '2',
      }),
    ).toMatchObject({ PROVIDER_TIMEOUT_MS: 3_800 });
    expect(
      problemsOf({
        ...valid,
        PROVIDER_TIMEOUT_MS: '4000',
        PROVIDER_MAX_RETRIES: '2',
      }).problems,
    ).toEqual([
      {
        name: 'PROVIDER_TIMEOUT_MS',
        reason: expect.stringContaining('15000 ms'),
      },
    ]);
    expect(
      problemsOf({
        ...valid,
        PROVIDER_TIMEOUT_MS: '2000',
        PROVIDER_MAX_RETRIES: '5',
      }).problems,
    ).toEqual([{ name: 'PROVIDER_TIMEOUT_MS', reason: expect.any(String) }]);
  });

  it('requires the simulated latency to be shorter than the provider time limit', () => {
    expect(
      problemsOf({ ...valid, FAKE_PROVIDER_LATENCY_MS: '2000' }).problems,
    ).toEqual([
      {
        name: 'FAKE_PROVIDER_LATENCY_MS',
        reason: 'must be lower than PROVIDER_TIMEOUT_MS',
      },
    ]);
  });

  it.each([
    ['DATABASE_POOL_MAX', '1'],
    ['DATABASE_POOL_MAX', '101'],
    ['PROVIDER_TIMEOUT_MS', '99'],
    ['PROVIDER_MAX_RETRIES', '6'],
    ['FAKE_PROVIDER_LATENCY_MS', '-1'],
  ])('bounds %s (rejects %s)', (name, value) => {
    expect(
      problemsOf({ ...valid, [name]: value }).problems.map((p) => p.name),
    ).toContain(name);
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
        'WEBHOOK_SECRET_KEY',
      ].sort(),
    );
    expect(message).toContain('7 problems');
  });

  it('lists all required settings when the configuration is empty', () => {
    const { problems } = problemsOf({});
    expect(problems.map((p) => p.name)).toEqual([
      'DATABASE_URL',
      'REDIS_URL',
      'RABBITMQ_URL',
      'OPERATOR_API_KEY',
      'WEBHOOK_SECRET_KEY',
    ]);
  });

  describe('webhook settings (feature 005)', () => {
    it('has safe defaults: no HTTP, no private hosts, worker on', () => {
      const env = validateEnv(valid);
      expect(env).toMatchObject({
        WEBHOOK_ALLOW_HTTP: false,
        WEBHOOK_ALLOWED_PRIVATE_HOSTS: [],
        WEBHOOK_WORKER_ENABLED: true,
        WEBHOOK_POLL_INTERVAL_MS: 200,
        WEBHOOK_CONCURRENCY: 10,
        WEBHOOK_MAX_IN_FLIGHT_PER_ENDPOINT: 2,
        WEBHOOK_TIMEOUT_MS: 5_000,
        WEBHOOK_MAX_ATTEMPTS: 10,
        WEBHOOK_RETRY_BASE_MS: 60_000,
        WEBHOOK_RETRY_MAX_MS: 21_600_000,
      });
    });

    it('parses the private host list trimmed and lower-cased', () => {
      expect(
        validateEnv({
          ...valid,
          WEBHOOK_ALLOWED_PRIVATE_HOSTS: ' Host.Docker.Internal , 127.0.0.1,',
        }).WEBHOOK_ALLOWED_PRIVATE_HOSTS,
      ).toEqual(['host.docker.internal', '127.0.0.1']);
    });

    it.each([
      ['not base64!', 'must be 32 bytes in base64 (openssl rand -base64 32)'],
      [
        Buffer.alloc(16).toString('base64'),
        'must be 32 bytes in base64 (openssl rand -base64 32)',
      ],
    ])('rejects the secret key %s without echoing it', (key, reason) => {
      const { problems, message } = problemsOf({
        ...valid,
        WEBHOOK_SECRET_KEY: key,
      });
      expect(problems).toEqual([{ name: 'WEBHOOK_SECRET_KEY', reason }]);
      expect(message).not.toContain(key);
    });

    it('refuses local-only webhook settings in production', () => {
      const { problems } = problemsOf({
        ...valid,
        NODE_ENV: 'production',
        WEBHOOK_ALLOW_HTTP: 'true',
        WEBHOOK_ALLOWED_PRIVATE_HOSTS: 'localhost',
      });
      expect(problems).toEqual([
        { name: 'WEBHOOK_ALLOW_HTTP', reason: 'must be false in production' },
        {
          name: 'WEBHOOK_ALLOWED_PRIVATE_HOSTS',
          reason: 'must be empty in production',
        },
      ]);
    });

    it('refuses the example webhook key in production only', () => {
      const example = {
        ...valid,
        WEBHOOK_SECRET_KEY: EXAMPLE_WEBHOOK_SECRET_KEY,
      };
      expect(
        problemsOf({ ...example, NODE_ENV: 'production' }).problems,
      ).toEqual([
        {
          name: 'WEBHOOK_SECRET_KEY',
          reason: 'must not be the example key in production',
        },
      ]);
      expect(() => validateEnv(example)).not.toThrow();
    });

    it('rejects a retry base above the cap', () => {
      const { problems } = problemsOf({
        ...valid,
        WEBHOOK_RETRY_BASE_MS: '5000',
        WEBHOOK_RETRY_MAX_MS: '1000',
      });
      expect(problems).toEqual([
        {
          name: 'WEBHOOK_RETRY_BASE_MS',
          reason: 'must not be higher than WEBHOOK_RETRY_MAX_MS',
        },
      ]);
    });
  });

  describe('refund settings (feature 006)', () => {
    it('has defaults: worker on, 8 attempts over about 1 to 2 hours', () => {
      expect(validateEnv(valid)).toMatchObject({
        REFUND_WORKER_ENABLED: true,
        REFUND_RETRY_POLL_MS: 1_000,
        REFUND_RETRY_BATCH: 10,
        REFUND_MAX_ATTEMPTS: 8,
        REFUND_RETRY_BASE_MS: 60_000,
        REFUND_RETRY_MAX_MS: 3_600_000,
      });
    });

    it('needs at least 2 attempts, so a final timeout is never the request itself', () => {
      expect(
        problemsOf({ ...valid, REFUND_MAX_ATTEMPTS: '1' }).problems,
      ).toEqual([{ name: 'REFUND_MAX_ATTEMPTS', reason: expect.any(String) }]);
    });

    it('rejects a retry base above the cap', () => {
      expect(
        problemsOf({
          ...valid,
          REFUND_RETRY_BASE_MS: '5000',
          REFUND_RETRY_MAX_MS: '1000',
        }).problems,
      ).toEqual([
        {
          name: 'REFUND_RETRY_BASE_MS',
          reason: 'must not be higher than REFUND_RETRY_MAX_MS',
        },
      ]);
    });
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
      READINESS_DRAIN_MS: '20000',
      SHUTDOWN_TIMEOUT_MS: '20000',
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
      READINESS_DRAIN_MS: '25000',
      SHUTDOWN_TIMEOUT_MS: '20000',
    });
    expect(problems.map((p) => p.name).sort()).toEqual([
      'DATABASE_URL',
      'READINESS_DRAIN_MS',
    ]);
  });

  it('exposes the full list of setting names', () => {
    expect(ENV_KEYS).toContain('DATABASE_URL');
    expect(ENV_KEYS).toContain('OUTBOX_RELAY_ENABLED');
    expect(ENV_KEYS).toContain('REFUND_MAX_ATTEMPTS');
    expect(ENV_KEYS).toHaveLength(43);
  });
});
