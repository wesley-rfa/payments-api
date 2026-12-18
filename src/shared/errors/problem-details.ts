import type { ErrorCode } from './error-codes.js';

/** One invalid field of a `VALIDATION_FAILED` response. */
export interface FieldError {
  path: string;
  code: string;
  message: string;
}

/** RFC 9457 Problem Details body, with the extension members of data-model.md. */
export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: ErrorCode;
  requestId: string;
  errors?: FieldError[];
  /** Machine-readable facts about the error, never translated (feature 006). */
  details?: Record<string, string | number>;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

const ERROR_DOCS_URL =
  'https://github.com/wesley-rfa/payments-api/blob/main/docs/error-codes.md';

/** Link to the code's section in docs/error-codes.md (GitHub heading anchors are lower case). */
export function problemType(code: ErrorCode): string {
  return `${ERROR_DOCS_URL}#${code.toLowerCase()}`;
}
