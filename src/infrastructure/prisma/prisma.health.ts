import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { PrismaService } from './prisma.service.js';

@Injectable()
export class PrismaHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    private readonly prisma: PrismaService,
  ) {}

  /** `SELECT 1`; the driver's error (which may name the host) is never reported. */
  isHealthy(key = 'database') {
    return this.health
      .check(key)
      .attempt(async () => {
        await this.prisma.$queryRaw`SELECT 1`.catch(() => {
          throw new Error('Database is unreachable');
        });
      })
      .withTimeout('1s');
  }
}
