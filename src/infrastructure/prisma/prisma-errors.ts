/**
 * True when `error` is a unique violation of the named index. With driver
 * adapters, Prisma's P2002 has no `meta.target`; the index name is in
 * `meta.driverAdapterError.cause.constraint.index`.
 */
export function isUniqueViolation(error: unknown, index: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, meta } = error as {
    code?: unknown;
    meta?: {
      driverAdapterError?: { cause?: { constraint?: { index?: unknown } } };
    };
  };
  return (
    code === 'P2002' &&
    meta?.driverAdapterError?.cause?.constraint?.index === index
  );
}
