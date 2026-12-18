import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { APP_OPTIONS, configureApp } from './app.setup.js';
import { AppConfigService } from './config/app-config.service.js';
import { ConfigValidationError } from './config/env.schema.js';
import { installShutdown } from './shutdown.js';

async function bootstrap(): Promise<void> {
  // AppModule is imported here, not at the top: ConfigModule validates the
  // environment while the module is being evaluated, and that error must be
  // caught below instead of crashing the process with a stack trace.
  const { AppModule } = await import('./app.module.js');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    ...APP_OPTIONS,
    abortOnError: false,
    bufferLogs: true,
    logger: false,
  });
  app.useLogger(app.get(Logger));
  configureApp(app);

  const config = app.get(AppConfigService);
  installShutdown(app, config.get('SHUTDOWN_TIMEOUT_MS'));
  await app.listen(config.get('PORT'), '0.0.0.0');
}

try {
  await bootstrap();
} catch (error) {
  if (error instanceof ConfigValidationError) {
    // Names and reasons only: the error never contains setting values.
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  throw error;
}
