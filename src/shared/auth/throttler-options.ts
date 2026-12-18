import type { ExecutionContext } from '@nestjs/common';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import type { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';
import type { Principal, RequestWithPrincipal } from './principal.js';

const WINDOW_MS = 60_000;

/** What the limit is counted against: one API key, or the operator. */
export const trackerOf = (principal: Principal): string =>
  principal.kind === 'merchant' ? `key:${principal.apiKeyId}` : 'operator';

/**
 * One counter per key and throttler. The package default also includes the
 * controller and handler names, which would make the limit per endpoint.
 */
export const rateLimitKey = (
  _context: ExecutionContext,
  tracker: string,
  throttlerName: string,
): string => `rl:${throttlerName}:${tracker}`;

const principalOf = (context: ExecutionContext): Principal | undefined =>
  context.switchToHttp().getRequest<RequestWithPrincipal>().principal;

export function throttlerOptions(
  limitPerMinute: number,
  storage: RedisThrottlerStorage,
): ThrottlerModuleOptions {
  return {
    throttlers: [{ name: 'default', ttl: WINDOW_MS, limit: limitPerMinute }],
    storage,
    // Runs after AuthGuard: public routes have no principal and are not limited.
    skipIf: (context) => principalOf(context) === undefined,
    getTracker: (req) => trackerOf((req as RequestWithPrincipal).principal!),
    generateKey: rateLimitKey,
  };
}
