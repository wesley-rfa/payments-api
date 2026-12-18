import { z } from 'zod';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

/**
 * Opaque cursor: the base64url of the last id of the previous page. Ids are
 * UUID v7, so ordering by id is ordering by creation time (keyset pagination).
 * Opaque, so the format can change without breaking clients.
 */
export const encodeCursor = (id: string): string =>
  Buffer.from(id, 'utf8').toString('base64url');

/** The id inside a cursor, or null if the value is not a cursor we issued. */
export function decodeCursor(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const id = Buffer.from(value, 'base64url').toString('utf8');
  return UUID.test(id) ? id : null;
}

export const pageQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE),
  cursor: z
    .string()
    .refine((value) => decodeCursor(value) !== null)
    .transform((value) => decodeCursor(value)!)
    .optional(),
});

/** Parsed query: `cursor` is already the decoded id. */
export type PageQuery = z.infer<typeof pageQuerySchema>;

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/**
 * Builds a page from up to `limit + 1` rows: the extra row only says that a
 * next page exists and is not returned.
 */
export function toPage<T extends { id: string }>(
  rows: readonly T[],
  limit: number,
): Page<T> {
  const data = rows.slice(0, limit);
  const hasMore = rows.length > limit;
  return {
    data,
    nextCursor: hasMore ? encodeCursor(data[data.length - 1]!.id) : null,
  };
}
