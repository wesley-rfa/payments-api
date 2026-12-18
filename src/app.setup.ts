import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppConfigService } from './config/app-config.service.js';
import { requestContextMiddleware } from './shared/context/request-context.js';
import { requestIdMiddleware } from './shared/http/request-id.middleware.js';

/** Options every app instance (main.ts and e2e tests) is created with. */
export const APP_OPTIONS = { bodyParser: false } as const;

/**
 * Applies the HTTP pipeline shared by main.ts and the e2e tests, in this order:
 * security headers → request id → JSON body parser (size limit) → request
 * context → Nest routing. The first two run before the body parser so that
 * requests rejected while parsing (malformed or oversized JSON) still get
 * headers and an id; the context runs after it (see requestContextMiddleware).
 */
export function configureApp(
  app: NestExpressApplication,
): NestExpressApplication {
  const config = app.get(AppConfigService);

  // Behind N proxies, take the client address from X-Forwarded-For (N hops);
  // with 0 the header is ignored, so a client cannot forge its address.
  const proxies = config.get('TRUST_PROXY');
  if (proxies > 0) app.set('trust proxy', proxies);

  app.use(helmet());
  app.use(requestIdMiddleware);
  app.useBodyParser('json', { limit: `${config.get('BODY_LIMIT_KB')}kb` });
  app.use(requestContextMiddleware);
  app.enableVersioning({ type: VersioningType.URI });

  return app;
}
