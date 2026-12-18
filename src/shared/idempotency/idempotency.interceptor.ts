import { isBusyError } from '../../infrastructure/prisma/prisma-errors.js';
import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { Request, Response } from 'express';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  catchError,
  defer,
  from,
  mergeMap,
  type Observable,
  of,
  throwError,
} from 'rxjs';
import type { RequestWithPrincipal } from '../auth/principal.js';
import { AppException } from '../errors/app.exception.js';
import { ValidationProblemException } from '../errors/validation-problem.exception.js';
import { fingerprint } from './fingerprint.js';
import {
  IDEMPOTENCY_KEY_HEADER,
  idempotencyKeySchema,
} from './idempotency-key.schema.js';
import {
  IdempotencyStore,
  type IdempotencyRecordView,
} from './idempotency.store.js';
import {
  IDEMPOTENCY_KEY_PROPERTY,
  IDEMPOTENT,
  type IdempotentOptions,
  type RequestWithIdempotencyKey,
} from './idempotent.decorator.js';

/**
 * How long a duplicate waits for the request that owns its key (FR-008).
 * An object, so e2e tests can shorten it in-process.
 */
export const IDEMPOTENCY_WAIT = { budgetMs: 10_000 };
const FIRST_POLL_MS = 50;
const MAX_POLL_MS = 250;

type IdempotentRequest = Request &
  RequestWithPrincipal &
  RequestWithIdempotencyKey;

interface Owned {
  id: string;
  token: string;
  key: string;
}

/**
 * Executes a keyed write request at most once at a time and replays its
 * successful result (research R2–R8):
 *
 * 1. claim the key; the owner runs the handler, stores a 2xx result, releases
 *    the key on a known error and keeps it locked on an unexpected one;
 * 2. a duplicate with another body gets 422; with the same body it replays the
 *    stored result, or polls until there is one (10 s at most, then 409).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);
  /** Replaceable in unit tests. */
  now: () => number = () => Date.now();
  wait: (ms: number) => Promise<unknown> = (ms) => sleep(ms);

  constructor(
    private readonly reflector: Reflector,
    private readonly store: IdempotencyStore,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const options = this.reflector.get<IdempotentOptions | undefined>(
      IDEMPOTENT,
      context.getHandler(),
    );
    if (!options) return next.handle();
    const http = context.switchToHttp();
    const req = http.getRequest<IdempotentRequest>();
    const res = http.getResponse<Response>();
    // handle() resolves to the stream to send: the handler's, or a replay.
    return defer(() => this.handle(req, res, next, options)).pipe(
      mergeMap((stream) => stream),
    );
  }

  private async handle(
    req: IdempotentRequest,
    res: Response,
    next: CallHandler,
    options: IdempotentOptions,
  ): Promise<Observable<unknown>> {
    const key = readKey(req, options);
    if (key === undefined) return next.handle();
    req[IDEMPOTENCY_KEY_PROPERTY] = key;

    const scope = scopeOf(req);
    const requestFingerprint = fingerprint(req.method, req.path, req.body);
    const deadline = this.now() + IDEMPOTENCY_WAIT.budgetMs;
    let pause = FIRST_POLL_MS;

    for (;;) {
      const claim = await this.store.claim(scope, key, requestFingerprint);
      if (claim.owned) {
        return this.runAsOwner({ ...claim, key }, res, next, options);
      }
      const record = await this.store.find(scope, key);
      if (record && record.fingerprint !== requestFingerprint) {
        throw new AppException('IDEMPOTENCY_KEY_MISMATCH');
      }
      if (record?.state === 'completed') return this.replay(record, res, key);
      if (this.now() >= deadline) {
        res.setHeader('Retry-After', '1');
        throw new AppException('IDEMPOTENCY_KEY_IN_PROGRESS');
      }
      // No record: its owner released it between our two statements; claim again.
      if (record === null) continue;
      await this.wait(pause);
      pause = Math.min(pause * 2, MAX_POLL_MS);
    }
  }

  private runAsOwner(
    owned: Owned,
    res: Response,
    next: CallHandler,
    options: IdempotentOptions,
  ): Observable<unknown> {
    return next.handle().pipe(
      mergeMap(async (body: unknown) => {
        await this.complete(owned, res.statusCode, body, options);
        return body;
      }),
      catchError((error: unknown) =>
        from(this.afterError(owned, error)).pipe(
          mergeMap(() => throwError(() => error)),
        ),
      ),
    );
  }

  private async complete(
    owned: Owned,
    status: number,
    body: unknown,
    options: IdempotentOptions,
  ): Promise<void> {
    try {
      if (status < 200 || status > 299) {
        await this.store.release(owned.id, owned.token);
        return;
      }
      const stored = options.stored ? options.stored(body) : body;
      const text = stored === undefined ? null : JSON.stringify(stored);
      const completed = await this.store.complete(
        owned.id,
        owned.token,
        status,
        text,
      );
      if (!completed) {
        this.logger.warn({
          msg: 'Idempotency key was taken over before completion',
          idempotencyKey: owned.key,
        });
      }
    } catch (error) {
      // The client still gets its result; the lock goes stale and a retry is
      // protected by the resource's own constraints (research R4, R5).
      this.logger.warn({
        msg: 'Could not store the idempotent result',
        idempotencyKey: owned.key,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async afterError(owned: Owned, error: unknown): Promise<void> {
    // A busy database rolled the work back, so the key can be released.
    if (!(error instanceof HttpException) && !isBusyError(error)) {
      // The outcome is unknown (it may have committed): keep the key locked
      // until it goes stale instead of letting a retry run it again.
      this.logger.warn({
        msg: 'Idempotency key kept locked after an unexpected error',
        idempotencyKey: owned.key,
      });
      return;
    }
    try {
      await this.store.release(owned.id, owned.token);
    } catch (releaseError) {
      this.logger.warn({
        msg: 'Could not release the idempotency key',
        idempotencyKey: owned.key,
        error:
          releaseError instanceof Error
            ? releaseError.message
            : String(releaseError),
      });
    }
  }

  private replay(
    record: IdempotencyRecordView,
    res: Response,
    key: string,
  ): Observable<unknown> {
    this.logger.log({
      msg: 'Idempotent replay',
      idempotencyKey: key,
      replayed: true,
    });
    res.status(record.responseStatus ?? res.statusCode);
    res.setHeader('Idempotent-Replayed', 'true');
    return of(
      record.responseBody === null
        ? undefined
        : (JSON.parse(record.responseBody) as unknown),
    );
  }
}

/** The validated header value, undefined when absent and optional. */
function readKey(
  req: IdempotentRequest,
  options: IdempotentOptions,
): string | undefined {
  const raw = req.headers[IDEMPOTENCY_KEY_HEADER];
  if (raw === undefined) {
    if (options.required) throw new AppException('IDEMPOTENCY_KEY_REQUIRED');
    return undefined;
  }
  const result = idempotencyKeySchema.safeParse(raw);
  if (!result.success) {
    const issues: StandardSchemaV1.Issue[] = result.error.issues.map(
      (issue) => ({ ...issue, path: [IDEMPOTENCY_KEY_HEADER, ...issue.path] }),
    );
    throw new ValidationProblemException('headers', issues);
  }
  return result.data;
}

/** Keys belong to the caller, so two merchants never share one. */
function scopeOf(req: IdempotentRequest): string {
  const { principal } = req;
  if (principal?.kind === 'merchant') return `merchant:${principal.merchantId}`;
  if (principal?.kind === 'operator') return 'operator';
  // @Idempotent() is only used on authenticated routes.
  throw new Error('Idempotent route without an authenticated caller');
}
