import {
  createParamDecorator,
  type ExecutionContext,
  SetMetadata,
} from '@nestjs/common';

export const IDEMPOTENT = 'idempotency:options';

export interface IdempotentOptions {
  /** Answer `400 IDEMPOTENCY_KEY_REQUIRED` when the header is missing. */
  required?: boolean;
  /**
   * Maps the response body before it is stored for replays, for example to
   * withhold a secret. Replays return what this returns.
   */
  stored?: (body: unknown) => unknown;
}

/**
 * Makes a write handler idempotent through the `Idempotency-Key` header.
 *
 * Only for handlers with a fixed status (`@HttpCode`): Nest sends a replay with
 * the route's status, not the stored one, so a handler that picks its status at
 * runtime would replay the wrong one.
 */
export const Idempotent = (options: IdempotentOptions = {}) =>
  SetMetadata(IDEMPOTENT, options);

/** Where the interceptor leaves the validated key for the handler. */
export const IDEMPOTENCY_KEY_PROPERTY = Symbol('idempotencyKey');

export interface RequestWithIdempotencyKey {
  [IDEMPOTENCY_KEY_PROPERTY]?: string;
}

/** The validated idempotency key of the request (undefined without the header). */
export const IdempotencyKeyHeader = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | undefined =>
    context.switchToHttp().getRequest<RequestWithIdempotencyKey>()[
      IDEMPOTENCY_KEY_PROPERTY
    ],
);
