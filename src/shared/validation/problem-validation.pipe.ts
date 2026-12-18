import {
  type ArgumentMetadata,
  Injectable,
  StandardSchemaValidationPipe,
} from '@nestjs/common';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import {
  type RequestPart,
  ValidationProblemException,
} from '../errors/validation-problem.exception.js';

const PART_BY_PARAMTYPE: Record<ArgumentMetadata['type'], RequestPart> = {
  body: 'body',
  query: 'query',
  param: 'params',
  custom: 'custom',
};

/**
 * A schema on one named value (`@Param('id', { schema })`) reports issues at
 * the root; prefix the value's name so the field reads `params.id`.
 */
function withFieldName(
  issues: readonly StandardSchemaV1.Issue[],
  name: string | undefined,
): readonly StandardSchemaV1.Issue[] {
  if (!name) return issues;
  return issues.map((issue) => ({
    ...issue,
    path: [name, ...(issue.path ?? [])],
  }));
}

/** Carries the issues out of the base pipe, which does not know the request part. */
class IssuesError extends Error {
  constructor(readonly issues: readonly StandardSchemaV1.Issue[]) {
    super('validation failed');
  }
}

/**
 * Validates every parameter declared with a Standard Schema (`@Body({ schema })`,
 * `@Query({ schema })`, ...). On failure it raises a `ValidationProblemException`
 * with the raw issues and the request part; the Problem Details filter
 * translates them into `errors[]`.
 */
@Injectable()
export class ProblemValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({ exceptionFactory: (issues) => new IssuesError(issues) });
  }

  override async transform<T = unknown>(
    value: T,
    metadata: ArgumentMetadata,
  ): Promise<T> {
    try {
      return await super.transform(value, metadata);
    } catch (error) {
      if (error instanceof IssuesError) {
        throw new ValidationProblemException(
          PART_BY_PARAMTYPE[metadata.type],
          withFieldName(error.issues, metadata.data),
        );
      }
      throw error;
    }
  }
}
