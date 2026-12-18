import { createHash } from 'node:crypto';

/**
 * JSON with object keys sorted at every level and no whitespace, so two bodies
 * that mean the same thing ({"a":1,"b":2} and { "b": 2, "a": 1 }) give the same
 * text. Written straight to a string: building a new object would silently drop
 * a "__proto__" key and hide a difference between two bodies.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    .join(',')}}`;
}

/**
 * Express matches routes case-insensitively and ignores a trailing slash, so
 * /v1/Payments/ and /v1/payments are the same endpoint.
 */
export function normalizePath(path: string): string {
  const trimmed = path.toLowerCase().replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * Identifies a request for idempotency: method, endpoint and body. Headers
 * (Accept-Language included) are not part of it.
 */
export function fingerprint(
  method: string,
  path: string,
  body: unknown,
): string {
  const canonical = body === undefined ? '' : canonicalJson(body);
  return createHash('sha256')
    .update(`${method.toUpperCase()} ${normalizePath(path)}\n${canonical}`)
    .digest('hex');
}
