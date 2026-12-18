import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './support/create-test-app.js';

// Separate file: the module graph (and so ConditionalModule's decision) is per test file.
describe('Diagnostics in production (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({ NODE_ENV: 'production' });
  });
  afterAll(() => app.close());

  it.each([
    ['post', '/v1/diagnostics/validation'],
    ['get', '/v1/diagnostics/slow'],
    ['get', '/v1/diagnostics/failure'],
  ] as const)('%s %s → 404 ROUTE_NOT_FOUND', async (method, path) => {
    const res = await request(app.getHttpServer())[method](path);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('ROUTE_NOT_FOUND');
  });

  it('still serves health checks', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});
