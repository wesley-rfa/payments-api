import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module.js';
import { AppI18nModule } from './shared/i18n/app-i18n.module.js';

@Module({
  imports: [AppConfigModule, AppI18nModule],
})
export class AppModule {}
