import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './support/create-test-app.js';

const UUID = /^[0-9a-f-]{36}$/;

function expectProblem(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
  expect(res.body).toMatchObject({
    status,
    code,
    instance: expect.any(String),
  });
  expect(res.body.type).toMatch(new RegExp(`#${code.toLowerCase()}$`));
  expect(res.body.title).toEqual(expect.any(String));
  expect(res.body.detail).toEqual(expect.any(String));
  expect(res.body.requestId).toBe(res.headers['x-request-id']);
}

describe('Error contract (e2e)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<NestExpressApplication['getHttpServer']>;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
  });
  afterAll(() => app.close());

  describe('unknown routes → 404 ROUTE_NOT_FOUND', () => {
    it.each([
      ['GET', '/v1/nope'],
      ['GET', '/nope'],
      ['DELETE', '/health/live'],
    ])('%s %s', async (method, path) => {
      const res = await request(http)[method.toLowerCase() as 'get'](path);
      expectProblem(res, 404, 'ROUTE_NOT_FOUND');
      expect(res.body.instance).toBe(path);
      expect(res.body.detail).toContain(`${method} ${path}`);
    });

    it('reports the path without the query string', async () => {
      const res = await request(http).get('/v1/nope?secret=1');
      expect(res.body.instance).toBe('/v1/nope');
    });
  });

  describe('validation → 400 VALIDATION_FAILED', () => {
    it('lists every invalid field with path, code and message', async () => {
      const res = await request(http)
        .post('/v1/diagnostics/validation')
        .send({ name: 'a', amount: 0, extra: true });
      expectProblem(res, 400, 'VALIDATION_FAILED');
      expect(res.body.errors).toEqual([
        { path: 'body.name', code: 'too_small', message: expect.any(String) },
        { path: 'body.amount', code: 'too_small', message: expect.any(String) },
        {
          path: 'body.extra',
          code: 'unrecognized_keys',
          message: expect.any(String),
        },
      ]);
    });

    it('reports an invalid whole body at the part itself', async () => {
      const res = await request(http)
        .post('/v1/diagnostics/validation')
        .send([1, 2]);
      expectProblem(res, 400, 'VALIDATION_FAILED');
      expect(res.body.errors).toEqual([
        { path: 'body', code: 'invalid_type', message: expect.any(String) },
      ]);
    });

    it('validates query parameters', async () => {
      const res = await request(http).get('/v1/diagnostics/slow?ms=99999');
      expectProblem(res, 400, 'VALIDATION_FAILED');
      expect(res.body.errors).toEqual([
        { path: 'query.ms', code: 'too_big', message: expect.any(String) },
      ]);
    });

    it('accepts a valid payload', async () => {
      await request(http)
        .post('/v1/diagnostics/validation')
        .send({ name: 'Ada', amount: 10 })
        .expect(200, { name: 'Ada', amount: 10 });
    });
  });

  it('malformed JSON → 400 MALFORMED_REQUEST', async () => {
    const res = await request(http)
      .post('/v1/diagnostics/validation')
      .set('content-type', 'application/json')
      .send('{"name": ');
    expectProblem(res, 400, 'MALFORMED_REQUEST');
    expect(res.body.errors).toBeUndefined();
  });

  it('body over the limit → 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await request(http)
      .post('/v1/diagnostics/validation')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ name: 'a'.repeat(101 * 1024), amount: 1 }));
    expectProblem(res, 413, 'PAYLOAD_TOO_LARGE');
    expect(res.body.detail).toContain('100');
  });

  it('unexpected failure → 500 INTERNAL_ERROR without internals, logged with the request id', async () => {
    const log = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const res = await request(http)
      .get('/v1/diagnostics/failure')
      .set('x-request-id', 'trace-500');
    expectProblem(res, 500, 'INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(
      /must never reach|at .+\.(js|ts)/,
    );
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'trace-500',
        err: expect.any(Error),
      }),
      expect.any(String),
    );
    log.mockRestore();
  });

  describe('request id', () => {
    it('echoes a valid client id', async () => {
      const res = await request(http)
        .get('/v1/nope')
        .set('x-request-id', 'client-id_1.2');
      expect(res.headers['x-request-id']).toBe('client-id_1.2');
      expect(res.body.requestId).toBe('client-id_1.2');
    });

    it('replaces an invalid client id', async () => {
      const res = await request(http)
        .get('/v1/nope')
        .set('x-request-id', 'bad id!');
      expect(res.headers['x-request-id']).toMatch(UUID);
    });

    it('is present on body-parser errors', async () => {
      const res = await request(http)
        .post('/v1/diagnostics/validation')
        .set('content-type', 'application/json')
        .set('x-request-id', 'parser-err')
        .send('{oops');
      expect(res.headers['x-request-id']).toBe('parser-err');
      expect(res.body.requestId).toBe('parser-err');
    });
  });

  it('sends security headers on error responses', async () => {
    const res = await request(http).get('/v1/nope');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
