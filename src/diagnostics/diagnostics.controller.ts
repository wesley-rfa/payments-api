import { setTimeout as sleep } from 'node:timers/promises';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { PrismaService } from '../infrastructure/prisma/prisma.service.js';
import { RabbitMqConnection } from '../infrastructure/rabbitmq/rabbitmq.connection.js';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.module.js';
import { Public } from '../shared/auth/decorators.js';
import {
  type SlowQuery,
  slowQuerySchema,
  type ValidationProbe,
  validationProbeSchema,
} from './diagnostics.schemas.js';

/**
 * Test-only endpoints that exercise the error contract and graceful shutdown.
 * The module is not loaded when NODE_ENV is production.
 */
@Public()
@Controller({ path: 'diagnostics', version: '1' })
export class DiagnosticsController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly rabbitmq: RabbitMqConnection,
  ) {}

  @Post('validation')
  @HttpCode(200)
  validation(
    @Body({ schema: validationProbeSchema }) body: ValidationProbe,
  ): ValidationProbe {
    return body;
  }

  @Get('slow')
  async slow(
    @Query({ schema: slowQuerySchema }) query: SlowQuery,
  ): Promise<{ waitedMs: number }> {
    await sleep(query.ms);
    if (query.touchDependencies) {
      await this.prisma.$queryRaw`SELECT 1`;
      await this.redis.ping();
      const channel = await this.rabbitmq.channelModel.createChannel();
      await channel.close();
    }
    return { waitedMs: query.ms };
  }

  @Get('failure')
  failure(): never {
    throw new Error(
      'Diagnostic failure: this message must never reach the client',
    );
  }
}
