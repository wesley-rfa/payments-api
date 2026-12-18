import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import en from '../src/i18n/en/errors.json' with { type: 'json' };
import ptBR from '../src/i18n/pt-BR/errors.json' with { type: 'json' };
import { createTestApp } from './support/create-test-app.js';

type Http = ReturnType<NestExpressApplication['getHttpServer']>;
type Case = [
  label: string,
  code: keyof typeof en,
  send: (http: Http, lang: string) => request.Test,
];

const cases: Case[] = [
  [
    'unknown route',
    'ROUTE_NOT_FOUND',
    (http, lang) => request(http).get('/v1/nope').set('accept-language', lang),
  ],
  [
    'validation',
    'VALIDATION_FAILED',
    (http, lang) =>
      request(http)
        .post('/v1/diagnostics/validation')
        .set('accept-language', lang)
        .send({ name: 'a', amount: 1 }),
  ],
  [
    'malformed body',
    'MALFORMED_REQUEST',
    (http, lang) =>
      request(http)
        .post('/v1/diagnostics/validation')
        .set('accept-language', lang)
        .set('content-type', 'application/json')
        .send('{x'),
  ],
  [
    'body too large',
    'PAYLOAD_TOO_LARGE',
    (http, lang) =>
      request(http)
        .post('/v1/diagnostics/validation')
        .set('accept-language', lang)
        .set('content-type', 'application/json')
        .send(JSON.stringify({ name: 'a'.repeat(101 * 1024), amount: 1 })),
  ],
  [
    'failure',
    'INTERNAL_ERROR',
    (http, lang) =>
      request(http).get('/v1/diagnostics/failure').set('accept-language', lang),
  ],
];

describe('Localized errors (e2e)', () => {
  let app: NestExpressApplication;
  let http: Http;

  beforeAll(async () => {
    app = await createTestApp();
    http = app.getHttpServer();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => app.close());

  describe.each(cases)('%s', (_, code, send) => {
    it('answers in Brazilian Portuguese with the same code', async () => {
      const res = await send(http, 'pt-BR');
      expect(res.body.code).toBe(code);
      expect(res.body.title).toBe(ptBR[code].title);
      expect(res.headers['content-language']).toBe('pt-BR');
      expect(res.headers.vary).toContain('Accept-Language');
    });

    it('answers in English by default', async () => {
      const res = await send(http, '');
      expect(res.body.code).toBe(code);
      expect(res.body.title).toBe(en[code].title);
      expect(res.headers['content-language']).toBe('en');
    });
  });

  it('translates field messages', async () => {
    const res = await request(http)
      .post('/v1/diagnostics/validation')
      .set('accept-language', 'pt-BR')
      .send({ name: 'a', amount: 1 });
    expect(res.body.errors[0]).toEqual({
      path: 'body.name',
      code: 'too_small',
      message: 'deve ter pelo menos 2 caracteres',
    });
  });

  it.each([
    ['fr;q=0.9, pt-BR;q=0.8', 'pt-BR'],
    ['pt', 'pt-BR'],
    ['pt-PT', 'pt-BR'],
    ['de', 'en'],
    ['*', 'en'],
    ['%%%;q=x', 'en'],
  ])('Accept-Language %j → %s', async (header, locale) => {
    const res = await request(http)
      .get('/v1/nope')
      .set('accept-language', header);
    expect(res.headers['content-language']).toBe(locale);
    expect(res.body.title).toBe(
      locale === 'pt-BR'
        ? ptBR.ROUTE_NOT_FOUND.title
        : en.ROUTE_NOT_FOUND.title,
    );
  });
});
