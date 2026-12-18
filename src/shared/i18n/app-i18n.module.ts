import { join } from 'node:path';
import { Module } from '@nestjs/common';
import {
  AcceptLanguageLocaleResolver,
  I18nModule,
  JsonI18nLoader,
} from '@nestjs/i18n';
import { AppConfigService } from '../../config/app-config.service.js';
import '../../i18n/translations.js';

export const SUPPORTED_LOCALES = ['en', 'pt-BR'] as const;
export const DEFAULT_LOCALE = 'en';

/** Locales without a catalog of their own, and the catalog they read. */
export const LOCALE_FALLBACKS: Record<
  string,
  (typeof SUPPORTED_LOCALES)[number]
> = {
  pt: 'pt-BR',
  'pt-PT': 'pt-BR',
};

/** The catalog locale for a matched locale (`pt` → `pt-BR`). */
export function catalogLocale(matched: string | undefined): string | undefined {
  if (matched === undefined) return undefined;
  return LOCALE_FALLBACKS[matched] ?? matched;
}

/** Catalog directory: src/i18n in tests and dev, dist/i18n after `nest build`. */
export const I18N_PATH = join(import.meta.dirname, '..', '..', 'i18n');

@Module({
  imports: [
    I18nModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        defaultLocale: DEFAULT_LOCALE,
        supportedLocales: [...SUPPORTED_LOCALES],
        // "pt" and "pt-PT" read the Brazilian Portuguese catalog.
        fallbacks: LOCALE_FALLBACKS,
        loader: new JsonI18nLoader({ path: I18N_PATH }),
        missingKey: config.isProduction ? 'fallback' : 'throw',
      }),
      resolvers: [new AcceptLanguageLocaleResolver()],
    }),
  ],
})
export class AppI18nModule {}
