import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestWithId } from '../http/request-id.middleware.js';

interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `work` with the given request id as the current context. */
export function runWithRequestId<T>(requestId: string, work: () => T): T {
  return storage.run({ requestId }, work);
}

/**
 * The id of the HTTP request being handled, or null outside a request (relay,
 * consumers, scheduled jobs). Stored on outbox rows as the correlation id
 * (feature 004, research R3).
 */
export function currentRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}

/**
 * Enters the request context. Registered after the body parser: the parser
 * reads the body from socket events, which do not carry the context, so
 * entering it earlier would lose it before the handler runs.
 */
export function requestContextMiddleware(
  req: RequestWithId,
  _res: unknown,
  next: () => void,
): void {
  if (req.id === undefined) {
    next();
    return;
  }
  runWithRequestId(req.id, next);
}
