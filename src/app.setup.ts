import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppConfigService } from './config/app-config.service.js';
import { requestIdMiddleware } from './shared/http/request-id.middleware.js';

/** Options every app instance (main.ts and e2e tests) is created with. */
export const APP_OPTIONS = { bodyParser: false } as const;

/**
 * Applies the HTTP pipeline shared by main.ts and the e2e tests, in this order:
 * security headers → request id → JSON body parser (size limit) → Nest routing.
 * The first two run before the body parser so that requests rejected while
 * parsing (malformed or oversized JSON) still get headers and an id.
 */
export function configureApp(
  app: NestExpressApplication,
): NestExpressApplication {
  const config = app.get(AppConfigService);

  app.use(helmet());
  app.use(requestIdMiddleware);
  app.useBodyParser('json', { limit: `${config.get('BODY_LIMIT_KB')}kb` });
  app.enableVersioning({ type: VersioningType.URI });

  return app;
}
