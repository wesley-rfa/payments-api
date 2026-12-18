import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfigService } from '../../config/app-config.service.js';
import type { RequestWithId } from '../http/request-id.middleware.js';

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
          customProps: () => ({ service: 'payments-api' }),
          transport: config.get('LOG_PRETTY')
            ? { target: 'pino-pretty', options: { singleLine: true } }
            : undefined,
        },
      }),
    }),
  ],
})
export class AppLoggerModule {}
