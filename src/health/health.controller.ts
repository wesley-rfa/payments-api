import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';

/** Operational endpoints: outside the /v1 prefix, consumed by orchestrators. */
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  /** Liveness: the process is up. Never touches dependencies; a restart would not fix them. */
  @Get('live')
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
