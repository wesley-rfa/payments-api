import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module.js';
import { AppI18nModule } from './shared/i18n/app-i18n.module.js';
import { AppLoggerModule } from './shared/logging/logger.module.js';

@Module({
  imports: [AppConfigModule, AppLoggerModule, AppI18nModule],
})
export class AppModule {}
