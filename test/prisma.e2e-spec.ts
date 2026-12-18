import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';

describe('PrismaService', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('queries the database', async () => {
    const rows = await app.get(PrismaService).$queryRaw<
      { ok: number }[]
    >`SELECT 1 AS ok`;
    expect(rows).toEqual([{ ok: 1 }]);
  });
});
