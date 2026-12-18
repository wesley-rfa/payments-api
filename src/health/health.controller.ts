import {
  Controller,
  Get,
  Res,
  ServiceUnavailableException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import {
  HealthCheck,
  type HealthCheckResult,
  HealthCheckService,
} from '@nestjs/terminus';
import type { Response } from 'express';
import { Public } from '../shared/auth/decorators.js';
import { PrismaHealthIndicator } from '../infrastructure/prisma/prisma.health.js';
import { RabbitMqHealthIndicator } from '../infrastructure/rabbitmq/rabbitmq.health.js';
import { RedisHealthIndicator } from '../infrastructure/redis/redis.health.js';

/** Operational endpoints: outside the /v1 prefix, consumed by orchestrators. */
@Public()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: PrismaHealthIndicator,
    private readonly cache: RedisHealthIndicator,
    private readonly broker: RabbitMqHealthIndicator,
  ) {}

  /** Liveness: the process is up. Never touches dependencies; a restart would not fix them. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  /**
   * Readiness: can this instance serve traffic? 503 while a dependency is down
   * or the service is shutting down. The body is the health report in both
   * cases (not Problem Details), as orchestrators and dashboards expect.
   */
  @Get('ready')
  @HealthCheck()
  async ready(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthCheckResult> {
    try {
      return await this.health.check([
        () => this.database.isHealthy('database'),
        () => this.cache.isHealthy('cache'),
        () => this.broker.isHealthy('broker'),
      ]);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        res.status(error.getStatus());
        return error.getResponse() as HealthCheckResult;
      }
      throw error;
    }
  }
}
