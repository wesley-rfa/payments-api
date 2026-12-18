import {
  decodeCursor,
  encodeCursor,
  pageQuerySchema,
  toPage,
} from './cursor.js';

const ID = '01940f6c-6a1e-7b2c-8d3e-4f5a6b7c8d9e';

describe('cursor', () => {
  it('round-trips an id', () => {
    expect(decodeCursor(encodeCursor(ID))).toBe(ID);
  });

  it.each([
    ['empty', ''],
    ['not base64url', 'a+b/c='],
    ['not a uuid inside', Buffer.from('hello').toString('base64url')],
    ['upper-case uuid', Buffer.from(ID.toUpperCase()).toString('base64url')],
  ])('rejects a foreign value (%s)', (_label, value) => {
    expect(decodeCursor(value)).toBeNull();
  });
});

describe('pageQuerySchema', () => {
  it('defaults the page size and has no cursor', () => {
    expect(pageQuerySchema.parse({})).toEqual({ limit: 20 });
  });

  it('coerces the limit and decodes the cursor', () => {
    expect(
      pageQuerySchema.parse({ limit: '5', cursor: encodeCursor(ID) }),
    ).toEqual({ limit: 5, cursor: ID });
  });

  it.each([['0'], ['101'], ['1.5'], ['abc']])('rejects limit %s', (limit) => {
    const result = pageQuerySchema.safeParse({ limit });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['limit']);
  });

  it('rejects a cursor it did not issue', () => {
    const result = pageQuerySchema.safeParse({ cursor: 'nope!' });
    expect(result.error?.issues[0]).toMatchObject({
      path: ['cursor'],
      code: 'custom',
    });
  });
});

describe('toPage', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('returns a cursor when there is a next page', () => {
    expect(toPage(rows, 2)).toEqual({
      data: [{ id: 'a' }, { id: 'b' }],
      nextCursor: encodeCursor('b'),
    });
  });

  it('returns no cursor on the last page', () => {
    expect(toPage(rows, 3)).toEqual({ data: rows, nextCursor: null });
    expect(toPage([], 3)).toEqual({ data: [], nextCursor: null });
  });
});
