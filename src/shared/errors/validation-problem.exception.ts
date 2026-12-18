import type { StandardSchemaV1 } from '@standard-schema/spec';
import { AppException } from './app.exception.js';

/** Which part of the request failed validation; used as the first segment of field paths. */
export type RequestPart = 'body' | 'query' | 'params' | 'headers' | 'custom';

/** Raised by the validation pipe with the raw issues; the filter translates them. */
export class ValidationProblemException extends AppException {
  constructor(
    readonly part: RequestPart,
    readonly issues: readonly StandardSchemaV1.Issue[],
  ) {
    super('VALIDATION_FAILED');
    this.name = 'ValidationProblemException';
  }
}
