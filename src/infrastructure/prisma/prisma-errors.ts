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

/** Postgres lock_timeout, statement_timeout; Prisma transaction timeouts. */
const BUSY_POSTGRES_CODES = new Set(['55P03', '57014']);
const BUSY_PRISMA_CODES = new Set(['P2024', 'P2028']);
/** What node-postgres' pool throws when no connection frees up in time. */
const POOL_CHECKOUT_TIMEOUT = 'timeout exceeded when trying to connect';

/**
 * True when the database gave up waiting: for a lock, a statement, the
 * transaction, or a pooled connection. Callers answer 503 with Retry-After.
 */
export function isBusyError(error: unknown): boolean {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return false;
    const { code, meta, message, cause } = current as {
      code?: unknown;
      meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
      message?: unknown;
      cause?: unknown;
    };
    const pgCode = meta?.driverAdapterError?.cause?.originalCode;
    if (
      (typeof code === 'string' && BUSY_PRISMA_CODES.has(code)) ||
      (typeof pgCode === 'string' && BUSY_POSTGRES_CODES.has(pgCode)) ||
      (typeof message === 'string' && message.includes(POOL_CHECKOUT_TIMEOUT))
    ) {
      return true;
    }
    current = cause;
  }
  return false;
}

/** Prisma codes for an unreachable or dropped database. */
const UNREACHABLE_PRISMA_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017']);
/** Connection-level failures seen through the pg driver adapter. */
const UNREACHABLE_MESSAGE =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|Connection terminated|connection closed|Can't reach database/i;

/**
 * True when the database was busy or could not be reached: a failure of the
 * moment, not of the work itself. Event consumers retry these without using up
 * a message's attempts (feature 004, FR-015).
 */
export function isTransientDatabaseError(error: unknown): boolean {
  if (isBusyError(error)) return true;
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return false;
    const { code, message, cause } = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (
      (typeof code === 'string' && UNREACHABLE_PRISMA_CODES.has(code)) ||
      (typeof message === 'string' && UNREACHABLE_MESSAGE.test(message))
    ) {
      return true;
    }
    current = cause;
  }
  return false;
}
