import { HttpStatus } from '@nestjs/common';

/**
 * The error code catalog. Codes are stable, machine-readable and never
 * translated; each always comes with the same HTTP status. Human-readable text
 * lives in src/i18n/<locale>/errors.json and the public list in docs/error-codes.md.
 */
export const ERROR_CODES = {
  BAD_REQUEST: HttpStatus.BAD_REQUEST,
  VALIDATION_FAILED: HttpStatus.BAD_REQUEST,
  MALFORMED_REQUEST: HttpStatus.BAD_REQUEST,
  UNAUTHORIZED: HttpStatus.UNAUTHORIZED,
  FORBIDDEN: HttpStatus.FORBIDDEN,
  ROUTE_NOT_FOUND: HttpStatus.NOT_FOUND,
  RESOURCE_NOT_FOUND: HttpStatus.NOT_FOUND,
  CONFLICT: HttpStatus.CONFLICT,
  MERCHANT_EMAIL_TAKEN: HttpStatus.CONFLICT,
  LAST_ACTIVE_KEY: HttpStatus.CONFLICT,
  API_KEY_REVOKED: HttpStatus.CONFLICT,
  IDEMPOTENCY_KEY_REQUIRED: HttpStatus.BAD_REQUEST,
  IDEMPOTENCY_KEY_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  IDEMPOTENCY_KEY_IN_PROGRESS: HttpStatus.CONFLICT,
  PAYMENT_INVALID_TRANSITION: HttpStatus.CONFLICT,
  REFUND_EXCEEDS_REFUNDABLE: HttpStatus.CONFLICT,
  WEBHOOK_URL_NOT_ALLOWED: HttpStatus.UNPROCESSABLE_ENTITY,
  WEBHOOK_ENDPOINT_LIMIT: HttpStatus.CONFLICT,
  WEBHOOK_DELIVERY_NOT_RETRYABLE: HttpStatus.CONFLICT,
  PROVIDER_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  PAYLOAD_TOO_LARGE: HttpStatus.PAYLOAD_TOO_LARGE,
  UNSUPPORTED_MEDIA_TYPE: HttpStatus.UNSUPPORTED_MEDIA_TYPE,
  TOO_MANY_REQUESTS: HttpStatus.TOO_MANY_REQUESTS,
  INTERNAL_ERROR: HttpStatus.INTERNAL_SERVER_ERROR,
  SERVICE_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
} as const satisfies Record<string, HttpStatus>;

export type ErrorCode = keyof typeof ERROR_CODES;

export const ALL_ERROR_CODES = Object.keys(ERROR_CODES) as ErrorCode[];

export function statusOf(code: ErrorCode): HttpStatus {
  return ERROR_CODES[code];
}
