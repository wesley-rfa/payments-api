const LANGUAGE_TAG = /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/;

/**
 * Picks the response locale from an `Accept-Language` header: entries ordered
 * by `q` (highest first, ties keep header order), `q=0` and malformed entries
 * skipped, the first one `match` accepts wins. Anything else gets `fallback`.
 *
 * The error filter resolves the locale itself because some errors (malformed
 * or oversized bodies) are raised before the i18n middleware runs.
 */
export function resolveLocale(
  header: string | string[] | undefined,
  match: (tag: string) => string | undefined,
  fallback: string,
): string {
  const value = Array.isArray(header) ? header.join(',') : header;
  if (!value) return fallback;

  const candidates = value
    .split(',')
    .map((entry, index) => {
      const [tag = '', ...params] = entry.trim().split(';');
      const qParam = params
        .map((p) => p.trim())
        .find((p) => p.toLowerCase().startsWith('q='));
      const q = qParam === undefined ? 1 : Number(qParam.slice(2));
      return { tag: tag.trim(), q, index };
    })
    .filter(
      ({ tag, q }) =>
        LANGUAGE_TAG.test(tag) && Number.isFinite(q) && q > 0 && q <= 1,
    )
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const { tag } of candidates) {
    const locale = match(tag);
    if (locale) return locale;
  }
  return fallback;
}
