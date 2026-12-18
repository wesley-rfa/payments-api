import { z } from 'zod';
import { ValidationProblemException } from '../errors/validation-problem.exception.js';
import { ProblemValidationPipe } from './problem-validation.pipe.js';

const schema = z.object({ amount: z.number().int().min(1) });
const pipe = new ProblemValidationPipe();

describe('ProblemValidationPipe', () => {
  it('returns the parsed value when valid', async () => {
    await expect(
      pipe.transform({ amount: 5 }, { type: 'body', schema }),
    ).resolves.toEqual({
      amount: 5,
    });
  });

  it('leaves parameters without a schema untouched', async () => {
    await expect(pipe.transform('raw', { type: 'query' })).resolves.toBe('raw');
  });

  it.each([
    ['body', 'body'],
    ['query', 'query'],
    ['param', 'params'],
  ] as const)(
    'raises a validation problem for %s as part %s',
    async (type, part) => {
      const error = await pipe
        .transform({ amount: 0 }, { type, schema })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationProblemException);
      expect(error).toMatchObject({ code: 'VALIDATION_FAILED', part });
      expect((error as ValidationProblemException).issues[0]).toMatchObject({
        code: 'too_small',
        path: ['amount'],
      });
    },
  );

  it('names the field when the schema validates one named value', async () => {
    const error = await pipe
      .transform('nope', { type: 'param', data: 'id', schema: z.uuid() })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ part: 'params' });
    expect((error as ValidationProblemException).issues[0]).toMatchObject({
      code: 'invalid_format',
      path: ['id'],
    });
  });
});
