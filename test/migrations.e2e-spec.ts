import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service.js';
import { createTestApp } from './support/create-test-app.js';

describe('Database migrations (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('are applied before the tests run', async () => {
    const rows = await app.get(PrismaService).$queryRaw<
      { table_name: string }[]
    >`SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name IN ('merchants', 'api_keys')
      ORDER BY table_name`;
    expect(rows.map((r) => r.table_name)).toEqual(['api_keys', 'merchants']);
  });
});
