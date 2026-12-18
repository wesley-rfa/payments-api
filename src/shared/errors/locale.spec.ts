import { resolveLocale } from './locale.js';

const supported: Record<string, string> = {
  en: 'en',
  'pt-br': 'pt-BR',
  pt: 'pt-BR',
};
const match = (tag: string) =>
  supported[tag.toLowerCase()] ?? supported[tag.split('-')[0]!.toLowerCase()];

describe('resolveLocale', () => {
  it.each([
    [undefined, 'en'],
    ['', 'en'],
    ['pt-BR', 'pt-BR'],
    ['pt', 'pt-BR'],
    ['fr;q=0.9, pt-BR;q=0.8', 'pt-BR'],
    ['en;q=0.5, pt-BR', 'pt-BR'],
    ['pt-BR;q=0, en', 'en'],
    ['fr, de', 'en'],
    ['*', 'en'],
    ['@@@, ;;;', 'en'],
    ['pt-BR;q=abc', 'en'],
    ['pt-BR;q=2', 'en'],
    ['en;Q=0.1, pt', 'pt-BR'],
  ])('%j → %s', (header, expected) => {
    expect(resolveLocale(header, match, 'en')).toBe(expected);
  });

  it('keeps header order for equal q values', () => {
    expect(resolveLocale('pt-BR, en', match, 'en')).toBe('pt-BR');
  });
});
