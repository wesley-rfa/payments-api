import type errors from './en/errors.json';
import type validation from './en/validation.json';

/** The English catalogs are the source of truth for translation keys. */
export interface Translations {
  errors: typeof errors;
  validation: typeof validation;
}

declare module '@nestjs/i18n' {
  interface I18nTypes {
    translations: Translations;
  }
}
