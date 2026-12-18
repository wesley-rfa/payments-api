import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { AppConfigService } from '../../config/app-config.service.js';
import { AppException } from '../errors/app.exception.js';
import { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';
import { ApiKeyAuthenticator } from './api-key-authenticator.js';
import { bearerToken, operatorKeyMatches } from './credentials.js';
import { IS_PUBLIC, OPERATOR_ONLY } from './decorators.js';
import type { Principal, RequestWithPrincipal } from './principal.js';

const FAILURE_WINDOW_MS = 60_000;

/** Counter of failed authentications per client address. */
export const authFailureKey = (ip: string | undefined): string =>
  `authfail:${ip ?? 'unknown'}`;

/**
 * Global guard: every route needs a credential unless marked @Public().
 * - @OperatorOnly() routes accept only the operator key.
 * - Other routes accept only an active merchant API key.
 * Every failure is the same 401, and failures per client address are limited
 * before any lookup, so keys cannot be guessed and invalid keys cannot load
 * the database.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticator: ApiKeyAuthenticator,
    private readonly config: AppConfigService,
    private readonly counters: RedisThrottlerStorage,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) {
      return true;
    }
    const http = context.switchToHttp();
    const req = http.getRequest<Request & RequestWithPrincipal>();
    const failureKey = authFailureKey(req.ip);

    const failures = await this.counters.peek(failureKey);
    if (
      failures &&
      failures.hits >= this.config.get('AUTH_FAILURE_LIMIT_PER_MINUTE')
    ) {
      http
        .getResponse<Response>()
        .setHeader('Retry-After', failures.resetSeconds);
      throw new AppException('TOO_MANY_REQUESTS');
    }

    const operatorOnly = this.reflector.getAllAndOverride<boolean>(
      OPERATOR_ONLY,
      targets,
    );
    const token = bearerToken(req.headers.authorization);
    const principal = token ? await this.identify(token, operatorOnly) : null;
    if (!principal) {
      await this.counters.hit(failureKey, FAILURE_WINDOW_MS);
      throw new AppException('UNAUTHORIZED');
    }
    req.principal = principal;
    return true;
  }

  private async identify(
    token: string,
    operatorOnly: boolean | undefined,
  ): Promise<Principal | null> {
    if (operatorOnly) {
      return operatorKeyMatches(token, this.config.get('OPERATOR_API_KEY'))
        ? { kind: 'operator' }
        : null;
    }
    const merchant = await this.authenticator.authenticate(token);
    return merchant ? { kind: 'merchant', ...merchant } : null;
  }
}
