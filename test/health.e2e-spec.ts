import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './support/create-test-app.js';

describe('Health (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.close());

  it('GET /health/live answers ok without a version prefix', async () => {
    const res = await request(app.getHttpServer())
      .get('/health/live')
      .expect(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('GET /health/ready reports every dependency up', async () => {
    // The broker connects in the background, so readiness may take a moment.
    const res = await vi.waitFor(
      async () => {
        const r = await request(app.getHttpServer()).get('/health/ready');
        expect(r.status).toBe(200);
        return r;
      },
      { timeout: 10_000, interval: 200 },
    );
    expect(res.body).toMatchObject({
      status: 'ok',
      info: {
        database: { status: 'up' },
        cache: { status: 'up' },
        broker: { status: 'up' },
      },
    });
  });

  it('is not served under /v1', async () => {
    await request(app.getHttpServer()).get('/v1/health/live').expect(404);
  });
});
