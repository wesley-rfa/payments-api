import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { I18nService } from '@nestjs/i18n';
import type { Request, Response } from 'express';
import { AppConfigService } from '../../config/app-config.service.js';
import { isBusyError } from '../../infrastructure/prisma/prisma-errors.js';
import { catalogLocale, DEFAULT_LOCALE } from '../i18n/app-i18n.module.js';
import {
  REQUEST_ID_HEADER,
  type RequestWithId,
} from '../http/request-id.middleware.js';
import { AppException, type ErrorParams } from './app.exception.js';
import { type ErrorCode, statusOf } from './error-codes.js';
import { resolveLocale } from './locale.js';
import { ValidationProblemException } from './validation-problem.exception.js';
import { toFieldErrors } from '../validation/field-errors.js';
import {
  type FieldError,
  PROBLEM_CONTENT_TYPE,
  type ProblemDetails,
  problemType,
} from './problem-details.js';

/** Catalog code for an HttpException that did not come from application code. */
const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'ROUTE_NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: 'UNSUPPORTED_MEDIA_TYPE',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

/** body-parser error types (carried as the HttpException cause by the Express adapter). */
const CODE_BY_BODY_PARSER_TYPE: Partial<Record<string, ErrorCode>> = {
  'entity.parse.failed': 'MALFORMED_REQUEST',
  'entity.too.large': 'PAYLOAD_TOO_LARGE',
};

export interface ClassifiedError {
  code: ErrorCode;
  params: ErrorParams;
  /** True when the error is a bug or an unexpected failure that must be logged with its stack. */
  unexpected: boolean;
}

/** Maps any thrown value to a catalog code. Never exposes the original message. */
export function classify(exception: unknown): ClassifiedError {
  if (exception instanceof AppException) {
    return {
      code: exception.code,
      params: exception.params,
      unexpected: false,
    };
  }
  if (exception instanceof HttpException) {
    const cause = exception.cause as { type?: unknown } | undefined;
    const parserCode =
      typeof cause?.type === 'string'
        ? CODE_BY_BODY_PARSER_TYPE[cause.type]
        : undefined;
    if (parserCode) return { code: parserCode, params: {}, unexpected: false };

    const status = exception.getStatus();
    // Nest's router raises `Cannot <METHOD> <path>`; any other 404 is about a resource.
    if (
      status === HttpStatus.NOT_FOUND &&
      !exception.message.startsWith('Cannot ')
    ) {
      return { code: 'RESOURCE_NOT_FOUND', params: {}, unexpected: false };
    }
    const code = CODE_BY_STATUS[status];
    if (code) return { code, params: {}, unexpected: false };
    if (status < 500)
      return { code: 'BAD_REQUEST', params: {}, unexpected: false };
  }
  return { code: 'INTERNAL_ERROR', params: {}, unexpected: true };
}

/**
 * Turns every error into an RFC 9457 Problem Details response: a stable code
 * from the catalog, `title` and `detail` translated for the client's
 * `Accept-Language`, and the request id. Unexpected errors are logged with
 * their stack and answered with a generic `INTERNAL_ERROR`.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  constructor(
    private readonly i18n: I18nService,
    private readonly config: AppConfigService,
  ) {}

  catch(caught: unknown, host: ArgumentsHost): void {
    // The database gave up waiting (pool, lock, statement or transaction):
    // that is load, not a bug, wherever it happened (auth, idempotency,
    // reads). Answer 503 with Retry-After instead of 500 (decision 039).
    const exception =
      !(caught instanceof AppException) && isBusyError(caught)
        ? new AppException(
            'SERVICE_UNAVAILABLE',
            {},
            { cause: caught, retryAfterSeconds: 1 },
          )
        : caught;
    const http = host.switchToHttp();
    const req = http.getRequest<Request & RequestWithId>();
    const res = http.getResponse<Response>();
    const requestId =
      req.id ?? String(res.getHeader(REQUEST_ID_HEADER) ?? 'unknown');

    const { code, params, unexpected } = classify(exception);
    if (unexpected) {
      this.logger.error(
        { requestId, err: exception },
        `Unhandled error on ${req.method} ${req.originalUrl}`,
      );
    } else if ((req as { log?: unknown }).log === undefined) {
      // Rejected by the body parser, before the HTTP logger middleware ran:
      // log it here so its request id can still be found.
      this.logger.warn(
        { requestId, method: req.method, url: req.originalUrl, code },
        `Request rejected before routing: ${code}`,
      );
    }
    if (res.headersSent) {
      res.end();
      return;
    }

    const locale = resolveLocale(
      req.headers['accept-language'],
      (tag) => catalogLocale(this.i18n.matchLocale(tag)),
      DEFAULT_LOCALE,
    );
    const instance = (req.originalUrl ?? req.url).split('?')[0] ?? '/';
    const args = {
      method: req.method,
      path: instance,
      requestId,
      limitKb: this.config.get('BODY_LIMIT_KB'),
      ...params,
    };
    const translate = (key: string) =>
      this.i18n.translate(key, { locale, args });

    const status = statusOf(code);
    const body: ProblemDetails = {
      type: problemType(code),
      title: translate(`errors.${code}.title`),
      status,
      detail: translate(`errors.${code}.detail`),
      instance,
      code,
      requestId,
    };
    const errors = this.fieldErrors(exception, locale);
    if (errors) body.errors = errors;
    if (exception instanceof AppException && exception.details) {
      body.details = exception.details;
    }

    // RFC 9110: a 401 must say which authentication scheme to use.
    if (code === 'UNAUTHORIZED') res.setHeader('WWW-Authenticate', 'Bearer');
    if (exception instanceof AppException && exception.retryAfterSeconds) {
      res.setHeader('Retry-After', String(exception.retryAfterSeconds));
    }
    res
      .status(status)
      .setHeader('Content-Type', `${PROBLEM_CONTENT_TYPE}; charset=utf-8`)
      .setHeader('Content-Language', locale)
      .setHeader('Vary', 'Accept-Language')
      .send(JSON.stringify(body));
  }

  /** Translated field details, for validation errors only. */
  private fieldErrors(
    exception: unknown,
    locale: string,
  ): FieldError[] | undefined {
    if (!(exception instanceof ValidationProblemException)) return undefined;
    return toFieldErrors(exception.part, exception.issues, (key, args) =>
      this.i18n.exists(key, locale)
        ? this.i18n.translate(key, { locale, args })
        : undefined,
    );
  }
}
