import { z } from 'zod';
import { type IssueTranslator, toFieldErrors } from './field-errors.js';

const catalog: Record<string, string> = {
  'validation.too_small.string': 'min {count}',
  'validation.invalid_type': 'expected {expected}',
  'validation.invalid_format.email': 'bad email',
  'validation.unrecognized_keys': 'unknown field',
  'validation.custom': 'invalid',
  'validation.too_small.number': 'at least {minimum}',
  'validation.too_small.number_exclusive': 'greater than {minimum}',
};
const translate: IssueTranslator = (key, args) =>
  catalog[key]?.replace(/\{(\w+)\}/g, (_, name: string) => String(args[name]));

const schema = z.strictObject({
  name: z.string().min(2),
  items: z.array(z.object({ email: z.email() })),
});

async function issuesOf(value: unknown) {
  const result = await schema['~standard'].validate(value);
  if (!('issues' in result) || !result.issues)
    throw new Error('expected issues');
  return result.issues;
}

describe('toFieldErrors', () => {
  it('maps nested paths, codes and translated messages', async () => {
    const errors = toFieldErrors(
      'body',
      await issuesOf({ name: 'a', items: [{ email: 'nope' }] }),
      translate,
    );
    expect(errors).toEqual([
      { path: 'body.name', code: 'too_small', message: 'min 2' },
      {
        path: 'body.items.0.email',
        code: 'invalid_format',
        message: 'bad email',
      },
    ]);
  });

  it('uses the part alone for an issue about the whole input', async () => {
    expect(toFieldErrors('body', await issuesOf('text'), translate)).toEqual([
      { path: 'body', code: 'invalid_type', message: 'expected object' },
    ]);
  });

  it('reports each unknown key separately', async () => {
    const errors = toFieldErrors(
      'query',
      await issuesOf({ name: 'ok', items: [], a: 1, b: 2 }),
      translate,
    );
    expect(errors).toEqual([
      { path: 'query.a', code: 'unrecognized_keys', message: 'unknown field' },
      { path: 'query.b', code: 'unrecognized_keys', message: 'unknown field' },
    ]);
  });

  it('uses the exclusive-bound message for gt/positive', async () => {
    const result = await z
      .object({ amount: z.number().positive() })
      ['~standard'].validate({ amount: 0 });
    const issues = 'issues' in result && result.issues ? result.issues : [];
    expect(toFieldErrors('body', issues, translate)).toEqual([
      { path: 'body.amount', code: 'too_small', message: 'greater than 0' },
    ]);
  });

  it('falls back to the generic message for an unknown issue code', () => {
    const errors = toFieldErrors(
      'params',
      [{ message: 'x', path: ['id'] }],
      translate,
    );
    expect(errors).toEqual([
      { path: 'params.id', code: 'custom', message: 'invalid' },
    ]);
  });
});
