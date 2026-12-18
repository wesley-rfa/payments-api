import { HttpException } from '@nestjs/common';
import { type ErrorCode, statusOf } from './error-codes.js';

/** Values interpolated into the translated `detail` of an error code. */
export type ErrorParams = Record<string, string | number>;

/**
 * The exception application code throws. It carries a catalog code and the
 * parameters for its message; the Problem Details filter turns it into the
 * response in the client's language.
 */
export class AppException extends HttpException {
  /** Seconds for the `Retry-After` header, when the client should retry later. */
  readonly retryAfterSeconds?: number;
  /** Values the client can act on, sent as `details` in the response. */
  readonly details?: Record<string, string | number>;

  constructor(
    readonly code: ErrorCode,
    readonly params: ErrorParams = {},
    options?: {
      cause?: unknown;
      retryAfterSeconds?: number;
      details?: Record<string, string | number>;
    },
  ) {
    super(code, statusOf(code), { cause: options?.cause });
    this.name = 'AppException';
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.details = options?.details;
  }
}
