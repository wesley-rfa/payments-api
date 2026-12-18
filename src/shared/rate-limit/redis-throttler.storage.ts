import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.module.js';

/**
 * Fixed window counter, atomically: count the hit, start the window on the
 * first hit (or if the key somehow has no expiry), return hits and time left.
 */
const HIT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
local pttl = redis.call('PTTL', KEYS[1])
if hits == 1 or pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return {hits, pttl}`;

/** Reads a counter without counting: hits so far and time left. */
const PEEK_SCRIPT = `
local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
return {hits, redis.call('PTTL', KEYS[1])}`;

/** What the throttler guard expects back (the type is not exported by the package). */
export type ThrottlerStorageRecord = Awaited<
  ReturnType<ThrottlerStorage['increment']>
>;

/** A slow Redis must not slow every request: give up after this long. */
export const RATE_LIMIT_TIMEOUT_MS = 200;
const WARN_INTERVAL_MS = 10_000;
/** After a failure, skip Redis this long, so only one request pays the timeout. */
export const RATE_LIMIT_COOLDOWN_MS = 5_000;

interface RateLimitCommands {
  rateLimitHit(key: string, ttlMs: number): Promise<[number, number]>;
  rateLimitPeek(key: string): Promise<[number, number]>;
}

export interface CounterState {
  hits: number;
  /** Whole seconds until the window resets, at least 1. */
  resetSeconds: number;
}

const toSeconds = (ms: number): number => Math.max(1, Math.ceil(ms / 1000));

/**
 * Rate-limit counters in Redis, shared by every instance. Fails open: when
 * Redis is down, slow or erroring, requests are allowed and a warning is
 * logged, so a cache outage never takes the API down. After a failure it
 * skips Redis for a few seconds, so a hanging Redis delays one request, not all.
 */
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly commands: RateLimitCommands;
  private lastWarnAt = 0;
  private skipUntil = 0;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly timeoutMs: number = RATE_LIMIT_TIMEOUT_MS,
  ) {
    redis.defineCommand('rateLimitHit', { numberOfKeys: 1, lua: HIT_SCRIPT });
    redis.defineCommand('rateLimitPeek', { numberOfKeys: 1, lua: PEEK_SCRIPT });
    this.commands = redis as unknown as RateLimitCommands;
  }

  /** The `@nestjs/throttler` contract. The guard blocks only when `isBlocked`. */
  async increment(
    key: string,
    ttl: number,
    limit: number,
  ): Promise<ThrottlerStorageRecord> {
    const state = await this.hit(key, ttl);
    if (!state) {
      return {
        totalHits: 0,
        timeToExpire: toSeconds(ttl),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
    return {
      totalHits: state.hits,
      timeToExpire: state.resetSeconds,
      isBlocked: state.hits > limit,
      timeToBlockExpire: state.resetSeconds,
    };
  }

  /** Counts one hit. Null when the store is unavailable (fail open). */
  hit(key: string, ttlMs: number): Promise<CounterState | null> {
    return this.run(() => this.commands.rateLimitHit(key, ttlMs));
  }

  /** Current count without counting. Null when the store is unavailable. */
  peek(key: string): Promise<CounterState | null> {
    return this.run(() => this.commands.rateLimitPeek(key));
  }

  private async run(
    command: () => Promise<[number, number]>,
  ): Promise<CounterState | null> {
    if (this.redis.status !== 'ready') {
      this.warn(`Redis is ${this.redis.status}`);
      return null;
    }
    if (Date.now() < this.skipUntil) return null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer within ${this.timeoutMs} ms`)),
          this.timeoutMs,
        );
      });
      const [hits, pttl] = await Promise.race([command(), timeout]);
      return { hits: Number(hits), resetSeconds: toSeconds(Number(pttl)) };
    } catch (error) {
      this.skipUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
      this.warn((error as Error).message);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private warn(reason: string): void {
    const now = Date.now();
    if (now - this.lastWarnAt < WARN_INTERVAL_MS) return;
    this.lastWarnAt = now;
    this.logger.warn(`Rate limiting skipped (fail open): ${reason}`);
  }
}
