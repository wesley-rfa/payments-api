import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { RequestPart } from '../errors/validation-problem.exception.js';
import type { FieldError } from '../errors/problem-details.js';

/** Translates `key` with `args`, or returns undefined when the catalog has no such key. */
export type IssueTranslator = (
  key: string,
  args: Record<string, unknown>,
) => string | undefined;

type Issue = StandardSchemaV1.Issue & Record<string, unknown>;

const segmentOf = (
  segment: PropertyKey | StandardSchemaV1.PathSegment,
): string => String(typeof segment === 'object' ? segment.key : segment);

function joinPath(
  part: RequestPart,
  path: readonly (PropertyKey | StandardSchemaV1.PathSegment)[] = [],
) {
  return [part, ...path.map(segmentOf)].join('.');
}

/** Primitive issue fields become placeholders; `count` drives plural forms. */
function argsOf(issue: Issue): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(issue)) {
    if (['string', 'number', 'boolean'].includes(typeof value))
      args[name] = value;
  }
  const count = issue.minimum ?? issue.maximum;
  if (typeof count === 'number') args.count = count;
  return args;
}

/** Catalog keys tried in order: `<code>.<origin>_exclusive`, `<code>.<format>`, `<code>.<origin>`, `<code>`, then `custom`. */
function keysOf(issue: Issue): string[] {
  const code = typeof issue.code === 'string' ? issue.code : 'custom';
  const origin = typeof issue.origin === 'string' ? issue.origin : undefined;
  // `gt`/`lt`/`positive()` are exclusive bounds: "greater than", not "at least".
  const exclusive =
    issue.inclusive === false && origin ? `${origin}_exclusive` : undefined;
  const keys = [exclusive, issue.format, origin]
    .filter((value): value is string => typeof value === 'string')
    .map((suffix) => `validation.${code}.${suffix}`);
  return [...keys, `validation.${code}`, 'validation.custom'];
}

function translateIssue(issue: Issue, translate: IssueTranslator): string {
  const args = argsOf(issue);
  for (const key of keysOf(issue)) {
    const message = translate(key, args);
    if (message !== undefined) return message;
  }
  return issue.message;
}

/**
 * Turns validator issues into the `errors[]` of a `VALIDATION_FAILED` response.
 * Paths start with the request part (`body.items.0.email`); an issue about the
 * whole input uses the part alone; each unknown key gets its own entry.
 */
export function toFieldErrors(
  part: RequestPart,
  issues: readonly StandardSchemaV1.Issue[],
  translate: IssueTranslator,
): FieldError[] {
  return issues.flatMap((raw) => {
    const issue = raw as Issue;
    const code = typeof issue.code === 'string' ? issue.code : 'custom';
    if (code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      return (issue.keys as string[]).map((key) => ({
        path: joinPath(part, [...(issue.path ?? []), key]),
        code,
        message: translateIssue(issue, translate),
      }));
    }
    return [
      {
        path: joinPath(part, issue.path),
        code,
        message: translateIssue(issue, translate),
      },
    ];
  });
}
