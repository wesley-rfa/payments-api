import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfigService } from '../../config/app-config.service.js';
import type { Principal, RequestWithPrincipal } from '../auth/principal.js';
import type { RequestWithId } from '../http/request-id.middleware.js';

/** Log fields that identify the caller without any secret. */
export const callerOf = (principal: Principal | undefined) =>
  principal?.kind === 'merchant'
    ? { merchantId: principal.merchantId, apiKeyId: principal.apiKeyId }
    : principal?.kind === 'operator'
      ? { caller: 'operator' }
      : {};

/** Request headers whose values never reach the logs. */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL'),
          // The id was assigned by requestIdMiddleware before Nest's middleware runs.
          genReqId: (req) => (req as RequestWithId).id ?? 'unknown',
          redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
          // Evaluated again when the response finishes, after AuthGuard ran:
          // identifies the caller by ids, never by key.
          customProps: (req) => ({
            service: 'payments-api',
            ...callerOf((req as RequestWithPrincipal).principal),
          }),
          transport: config.get('LOG_PRETTY')
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
        },
      }),
    }),
  ],
})
export class AppLoggerModule {}
