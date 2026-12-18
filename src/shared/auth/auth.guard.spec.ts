import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AppConfigService } from '../../config/app-config.service.js';
import { AppException } from '../errors/app.exception.js';
import type { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';
import type { ApiKeyAuthenticator } from './api-key-authenticator.js';
import { AuthGuard, authFailureKey } from './auth.guard.js';
import { IS_PUBLIC, OPERATOR_ONLY } from './decorators.js';
import type { RequestWithPrincipal } from './principal.js';

const OPERATOR_KEY = 'operator-key-0123456789abcdefghijklmnop';
const MERCHANT = { merchantId: 'm-1', apiKeyId: 'k-1' };

function setup({
  metadata = {},
  authorization,
  failures = null,
}: {
  metadata?: Record<string, boolean>;
  authorization?: string;
  failures?: { hits: number; resetSeconds: number } | null;
} = {}) {
  const reflector = {
    getAllAndOverride: (key: string) => metadata[key],
  } as unknown as Reflector;
  const authenticate = vi.fn(async (value: string) =>
    value === 'valid-merchant-key' ? MERCHANT : null,
  );
  const authenticator = { authenticate } as unknown as ApiKeyAuthenticator;
  const settings: Record<string, unknown> = {
    OPERATOR_API_KEY: OPERATOR_KEY,
    AUTH_FAILURE_LIMIT_PER_MINUTE: 3,
  };
  const config = {
    get: (name: string) => settings[name],
  } as unknown as AppConfigService;
  const peek = vi.fn(async () => failures);
  const hit = vi.fn(async () => null);
  const counters = { peek, hit } as unknown as RedisThrottlerStorage;

  const req: RequestWithPrincipal & {
    ip: string;
    headers: Record<string, string | undefined>;
  } = { ip: '10.0.0.1', headers: { authorization } };
  const setHeader = vi.fn();
  const context = {
    getHandler: () => () => {},
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ setHeader }),
    }),
  } as unknown as ExecutionContext;

  const guard = new AuthGuard(reflector, authenticator, config, counters);
  return { guard, context, req, authenticate, peek, hit, setHeader };
}

const codeOf = async (promise: Promise<unknown>) => {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AppException);
  return (error as AppException).code;
};

describe('AuthGuard', () => {
  it('lets public routes through without any check', async () => {
    const { guard, context, peek, authenticate } = setup({
      metadata: { [IS_PUBLIC]: true },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(peek).not.toHaveBeenCalled();
    expect(authenticate).not.toHaveBeenCalled();
  });

  it('identifies the merchant of a valid key', async () => {
    const { guard, context, req, hit } = setup({
      authorization: 'Bearer valid-merchant-key',
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.principal).toEqual({ kind: 'merchant', ...MERCHANT });
    expect(hit).not.toHaveBeenCalled();
  });

  it.each([
    ['no header', undefined],
    ['another scheme', 'Basic valid-merchant-key'],
    ['an invalid key', 'Bearer sk_test_wrong'],
    ['the operator key', `Bearer ${OPERATOR_KEY}`],
  ])('rejects %s with 401 and counts the failure', async (_label, header) => {
    const { guard, context, req, hit } = setup({ authorization: header });
    expect(await codeOf(guard.canActivate(context))).toBe('UNAUTHORIZED');
    expect(req.principal).toBeUndefined();
    expect(hit).toHaveBeenCalledWith(authFailureKey('10.0.0.1'), 60_000);
  });

  it('accepts only the operator key on operator-only routes', async () => {
    const operator = setup({
      metadata: { [OPERATOR_ONLY]: true },
      authorization: `Bearer ${OPERATOR_KEY}`,
    });
    await expect(operator.guard.canActivate(operator.context)).resolves.toBe(
      true,
    );
    expect(operator.req.principal).toEqual({ kind: 'operator' });

    const merchant = setup({
      metadata: { [OPERATOR_ONLY]: true },
      authorization: 'Bearer valid-merchant-key',
    });
    expect(await codeOf(merchant.guard.canActivate(merchant.context))).toBe(
      'UNAUTHORIZED',
    );
    expect(merchant.authenticate).not.toHaveBeenCalled();
  });

  it('answers 429 before any lookup once the address failed too often', async () => {
    const { guard, context, authenticate, hit, setHeader } = setup({
      authorization: 'Bearer valid-merchant-key',
      failures: { hits: 3, resetSeconds: 42 },
    });
    expect(await codeOf(guard.canActivate(context))).toBe('TOO_MANY_REQUESTS');
    expect(setHeader).toHaveBeenCalledWith('Retry-After', 42);
    expect(authenticate).not.toHaveBeenCalled();
    expect(hit).not.toHaveBeenCalled();
  });

  it('still authenticates below the failure limit or when counters are unavailable', async () => {
    for (const failures of [{ hits: 2, resetSeconds: 10 }, null]) {
      const { guard, context } = setup({
        authorization: 'Bearer valid-merchant-key',
        failures,
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }
  });
});
