import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { AppConfigService } from '../../config/app-config.service.js';
import { PrismaClient } from '../../generated/prisma/client.js';

/**
 * Prisma client over the node-postgres driver adapter. It does not connect at
 * startup (the pool connects on the first query), so the app boots while the
 * database is down and readiness reports it. Connections close only after
 * in-flight requests finish (onApplicationShutdown).
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnApplicationShutdown
{
  constructor(config: AppConfigService) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL'),
        max: config.get('DATABASE_POOL_MAX'),
        connectionTimeoutMillis: 2_000,
        // A frozen or silently dropped connection must fail, not hang a pool client forever.
        query_timeout: 10_000,
        statement_timeout: 10_000,
        keepAlive: true,
      }),
    });
  }

  async onApplicationShutdown(): Promise<void> {
    await this.$disconnect();
  }
}
