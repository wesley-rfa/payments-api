import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ALL_ERROR_CODES } from '../src/shared/errors/error-codes.js';

const I18N_DIR = join(import.meta.dirname, '..', 'src', 'i18n');
const LOCALES = readdirSync(I18N_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);
const NAMESPACES = ['errors', 'validation'];

type Catalog = { [key: string]: string | Catalog };

function load(locale: string, namespace: string): Catalog {
  return JSON.parse(
    readFileSync(join(I18N_DIR, locale, `${namespace}.json`), 'utf8'),
  ) as Catalog;
}

/** Flattens a catalog to `key → sorted placeholders`. */
function shape(catalog: Catalog, prefix = ''): Record<string, string[]> {
  return Object.entries(catalog).reduce<Record<string, string[]>>(
    (acc, [key, value]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'string') {
        acc[path] = [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
        return acc;
      }
      return { ...acc, ...shape(value, path) };
    },
    {},
  );
}

describe('i18n catalogs', () => {
  it('has English and Brazilian Portuguese', () => {
    expect(LOCALES.sort()).toEqual(['en', 'pt-BR']);
  });

  it.each(NAMESPACES)(
    '%s: every locale has the same keys and placeholders as en',
    (namespace) => {
      const reference = shape(load('en', namespace));
      for (const locale of LOCALES) {
        expect(shape(load(locale, namespace)), locale).toEqual(reference);
      }
    },
  );

  it('every error code has a title and a detail in every locale', () => {
    for (const locale of LOCALES) {
      const errors = load(locale, 'errors');
      expect(Object.keys(errors).sort(), locale).toEqual(
        [...ALL_ERROR_CODES].sort(),
      );
      for (const code of ALL_ERROR_CODES) {
        expect(errors[code], `${locale} ${code}`).toEqual({
          title: expect.any(String),
          detail: expect.any(String),
        });
      }
    }
  });

  it('every error code has a section in docs/error-codes.md', () => {
    const docs = readFileSync(
      join(import.meta.dirname, '..', 'docs', 'error-codes.md'),
      'utf8',
    );
    const sections = [...docs.matchAll(/^## ([A-Z][A-Z0-9_]*)$/gm)].map(
      (m) => m[1],
    );
    expect(sections.sort()).toEqual([...ALL_ERROR_CODES].sort());
  });
});
