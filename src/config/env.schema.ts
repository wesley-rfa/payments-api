import { z } from 'zod';

/** Treats an empty string as "not set", so `FOO=` behaves like a missing variable. */
const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const urlWithProtocol = (protocols: readonly string[]) =>
  z
    .string({
      error: (issue) =>
        issue.input === undefined ? 'is required' : 'must be text',
    })
    .refine(
      (value) => {
        try {
          return protocols.includes(new URL(value).protocol);
        } catch {
          return false;
        }
      },
      `must be a URL starting with ${protocols.map((p) => `${p}//`).join(' or ')}`,
    );

const intInRange = (min: number, max: number, fallback: number) =>
  z.coerce
    .number({ error: 'must be a number' })
    .int('must be a whole number')
    .min(min, `must be at least ${min}`)
    .max(max, `must be at most ${max}`)
    .default(fallback);

const booleanString = (fallback: boolean) =>
  z
    .enum(['true', 'false'], { error: 'must be "true" or "false"' })
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');

/**
 * Time limits of a payment transition (feature 003): the row lock wait and the
 * whole transaction, which also contains every provider attempt.
 */
export const TRANSITION_LOCK_TIMEOUT_MS = 3_000;
export const TRANSITION_TRANSACTION_TIMEOUT_MS = 15_000;
/** Pause before provider retry `n` (1-based): 100 ms, 200 ms, 400 ms… */
export const providerBackoffMs = (retry: number) => 100 * 2 ** (retry - 1);

/** Worst case spent on the provider in one transition: every attempt at the full limit. */
export function providerBudgetMs(
  timeoutMs: number,
  maxRetries: number,
): number {
  let backoff = 0;
  for (let retry = 1; retry <= maxRetries; retry += 1)
    backoff += providerBackoffMs(retry);
  return timeoutMs * (maxRetries + 1) + backoff;
}

const isNumber = (value: unknown): value is number => typeof value === 'number';

/** 32 random bytes in base64: the key that encrypts webhook secrets (feature 005, research R1). */
const base64Key = z
  .string({
    error: (issue) =>
      issue.input === undefined ? 'is required' : 'must be text',
  })
  .refine(
    (value) =>
      /^[A-Za-z0-9+/]+={0,2}$/.test(value) &&
      Buffer.from(value, 'base64').length === 32,
    'must be 32 bytes in base64 (openssl rand -base64 32)',
  );

/** Comma-separated host names or IP addresses, trimmed and lower-cased; empty means none. */
const hostList = z
  .string()
  .default('')
  .transform((value) =>
    value
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host.length > 0),
  );

/** Empty values count as missing; required schemas report "is required" for them. */
const setting = <T extends z.ZodType>(schema: T) =>
  z.preprocess(blankToUndefined, schema);

/** The published development key of `.env.example`: never valid in production. */
export const EXAMPLE_WEBHOOK_SECRET_KEY =
  'ZGV2LW9ubHktd2ViaG9vay1rZXktbm90LXNlY3JldCE=';

export const envSchema = z
  .object({
    NODE_ENV: setting(
      z
        .enum(['development', 'test', 'production'], {
          error: 'must be one of development, test, production',
        })
        .default('development'),
    ),
    PORT: setting(intInRange(1, 65_535, 3100)),
    DATABASE_URL: setting(urlWithProtocol(['postgresql:', 'postgres:'])),
    REDIS_URL: setting(urlWithProtocol(['redis:', 'rediss:'])),
    RABBITMQ_URL: setting(urlWithProtocol(['amqp:', 'amqps:'])),
    BODY_LIMIT_KB: setting(intInRange(1, 10_240, 100)),
    // Default above the 15 s transaction limit, so a shutdown does not cut a
    // payment transition short (decision 046). Lower values stay allowed.
    SHUTDOWN_TIMEOUT_MS: setting(intInRange(1_000, 60_000, 20_000)),
    READINESS_DRAIN_MS: setting(intInRange(0, 30_000, 1_000)),
    LOG_LEVEL: setting(
      z
        .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'], {
          error: 'must be one of fatal, error, warn, info, debug, trace',
        })
        .default('info'),
    ),
    LOG_PRETTY: setting(booleanString(false)),
    OPERATOR_API_KEY: setting(
      z
        .string({
          error: (issue) =>
            issue.input === undefined ? 'is required' : 'must be text',
        })
        .min(32, 'must be at least 32 characters'),
    ),
    RATE_LIMIT_PER_MINUTE: setting(intInRange(1, 100_000, 100)),
    AUTH_FAILURE_LIMIT_PER_MINUTE: setting(intInRange(1, 10_000, 20)),
    TRUST_PROXY: setting(intInRange(0, 10, 0)),
    DATABASE_POOL_MAX: setting(intInRange(2, 100, 10)),
    PROVIDER_TIMEOUT_MS: setting(intInRange(100, 30_000, 2_000)),
    PROVIDER_MAX_RETRIES: setting(intInRange(0, 5, 2)),
    FAKE_PROVIDER_LATENCY_MS: setting(intInRange(0, 5_000, 50)),
    OUTBOX_RELAY_ENABLED: setting(booleanString(true)),
    OUTBOX_POLL_INTERVAL_MS: setting(intInRange(20, 60_000, 500)),
    OUTBOX_BATCH_SIZE: setting(intInRange(1, 1_000, 100)),
    OUTBOX_MAX_BACKOFF_MS: setting(intInRange(100, 3_600_000, 60_000)),
    EVENT_CONSUMERS_ENABLED: setting(booleanString(true)),
    CONSUMER_PREFETCH: setting(intInRange(1, 50, 2)),
    CONSUMER_MAX_ATTEMPTS: setting(intInRange(1, 20, 5)),
    CONSUMER_RETRY_BASE_MS: setting(intInRange(10, 60_000, 1_000)),
    // Webhooks (feature 005, research R2–R5).
    WEBHOOK_SECRET_KEY: setting(base64Key),
    WEBHOOK_ALLOW_HTTP: setting(booleanString(false)),
    WEBHOOK_ALLOWED_PRIVATE_HOSTS: setting(hostList),
    WEBHOOK_WORKER_ENABLED: setting(booleanString(true)),
    WEBHOOK_POLL_INTERVAL_MS: setting(intInRange(20, 60_000, 200)),
    WEBHOOK_CONCURRENCY: setting(intInRange(1, 100, 10)),
    WEBHOOK_MAX_IN_FLIGHT_PER_ENDPOINT: setting(intInRange(1, 20, 2)),
    WEBHOOK_TIMEOUT_MS: setting(intInRange(100, 30_000, 5_000)),
    WEBHOOK_MAX_ATTEMPTS: setting(intInRange(1, 20, 10)),
    WEBHOOK_RETRY_BASE_MS: setting(intInRange(10, 3_600_000, 60_000)),
    WEBHOOK_RETRY_MAX_MS: setting(intInRange(10, 86_400_000, 21_600_000)),
    // Refunds (feature 006, data-model.md).
    REFUND_WORKER_ENABLED: setting(booleanString(true)),
    REFUND_RETRY_POLL_MS: setting(intInRange(50, 60_000, 1_000)),
    REFUND_RETRY_BATCH: setting(intInRange(1, 100, 10)),
    REFUND_MAX_ATTEMPTS: setting(intInRange(2, 20, 8)),
    REFUND_RETRY_BASE_MS: setting(intInRange(10, 3_600_000, 60_000)),
    REFUND_RETRY_MAX_MS: setting(intInRange(10, 86_400_000, 3_600_000)),
  })
  // `when` keeps this check running even if other settings are invalid, so every
  // problem is listed in one run.
  .refine(
    (env) =>
      typeof env.READINESS_DRAIN_MS !== 'number' ||
      typeof env.SHUTDOWN_TIMEOUT_MS !== 'number' ||
      env.READINESS_DRAIN_MS < env.SHUTDOWN_TIMEOUT_MS,
    {
      path: ['READINESS_DRAIN_MS'],
      message: 'must be lower than SHUTDOWN_TIMEOUT_MS',
      when: () => true,
    },
  )
  .refine(
    (env) =>
      !isNumber(env.PROVIDER_TIMEOUT_MS) ||
      !isNumber(env.PROVIDER_MAX_RETRIES) ||
      TRANSITION_LOCK_TIMEOUT_MS +
        providerBudgetMs(env.PROVIDER_TIMEOUT_MS, env.PROVIDER_MAX_RETRIES) <
        TRANSITION_TRANSACTION_TIMEOUT_MS,
    {
      path: ['PROVIDER_TIMEOUT_MS'],
      message: `times (PROVIDER_MAX_RETRIES + 1), plus backoff and the ${TRANSITION_LOCK_TIMEOUT_MS} ms lock wait, must stay under ${TRANSITION_TRANSACTION_TIMEOUT_MS} ms`,
      when: () => true,
    },
  )
  .refine(
    (env) =>
      !isNumber(env.FAKE_PROVIDER_LATENCY_MS) ||
      !isNumber(env.PROVIDER_TIMEOUT_MS) ||
      env.FAKE_PROVIDER_LATENCY_MS < env.PROVIDER_TIMEOUT_MS,
    {
      path: ['FAKE_PROVIDER_LATENCY_MS'],
      message: 'must be lower than PROVIDER_TIMEOUT_MS',
      when: () => true,
    },
  )
  .refine(
    (env) =>
      !isNumber(env.WEBHOOK_RETRY_BASE_MS) ||
      !isNumber(env.WEBHOOK_RETRY_MAX_MS) ||
      env.WEBHOOK_RETRY_BASE_MS <= env.WEBHOOK_RETRY_MAX_MS,
    {
      path: ['WEBHOOK_RETRY_BASE_MS'],
      message: 'must not be higher than WEBHOOK_RETRY_MAX_MS',
      when: () => true,
    },
  )
  .refine(
    (env) =>
      !isNumber(env.REFUND_RETRY_BASE_MS) ||
      !isNumber(env.REFUND_RETRY_MAX_MS) ||
      env.REFUND_RETRY_BASE_MS <= env.REFUND_RETRY_MAX_MS,
    {
      path: ['REFUND_RETRY_BASE_MS'],
      message: 'must not be higher than REFUND_RETRY_MAX_MS',
      when: () => true,
    },
  )
  // Reaching local addresses or plain HTTP is for development and tests only (research R2).
  .refine(
    (env) => env.NODE_ENV !== 'production' || env.WEBHOOK_ALLOW_HTTP !== true,
    {
      path: ['WEBHOOK_ALLOW_HTTP'],
      message: 'must be false in production',
      when: () => true,
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      !Array.isArray(env.WEBHOOK_ALLOWED_PRIVATE_HOSTS) ||
      env.WEBHOOK_ALLOWED_PRIVATE_HOSTS.length === 0,
    {
      path: ['WEBHOOK_ALLOWED_PRIVATE_HOSTS'],
      message: 'must be empty in production',
      when: () => true,
    },
  )
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' ||
      env.WEBHOOK_SECRET_KEY !== EXAMPLE_WEBHOOK_SECRET_KEY,
    {
      path: ['WEBHOOK_SECRET_KEY'],
      message: 'must not be the example key in production',
      when: () => true,
    },
  );

export type Env = z.infer<typeof envSchema>;

/** Names of every setting the service reads; `.env.example` must list exactly these. */
export const ENV_KEYS = Object.keys(envSchema.shape) as (keyof Env)[];

/** Settings whose values must never appear in logs or error messages. */
export const SECRET_ENV_KEYS: readonly (keyof Env)[] = [
  'DATABASE_URL',
  'REDIS_URL',
  'RABBITMQ_URL',
  'OPERATOR_API_KEY',
  'WEBHOOK_SECRET_KEY',
];

export class ConfigValidationError extends Error {
  constructor(readonly problems: readonly { name: string; reason: string }[]) {
    super(
      [
        `Invalid configuration (${problems.length} problem${problems.length === 1 ? '' : 's'}):`,
        ...problems.map(({ name, reason }) => `  - ${name}: ${reason}`),
      ].join('\n'),
    );
    this.name = 'ConfigValidationError';
  }
}

/**
 * Validates the raw environment. Lists every invalid setting by name and reason
 * and never echoes a value, so secrets cannot leak through startup errors.
 */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (result.success) return result.data;

  const problems = result.error.issues.map((issue) => ({
    name: String(issue.path[0] ?? 'environment'),
    reason: issue.message,
  }));
  const unique = problems.filter(
    (problem, index) =>
      problems.findIndex((p) => p.name === problem.name) === index,
  );
  throw new ConfigValidationError(unique);
}
