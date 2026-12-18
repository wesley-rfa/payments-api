import {
  BadRequestException,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { I18nService } from '@nestjs/i18n';
import type { AppConfigService } from '../../config/app-config.service.js';
import { AppException } from './app.exception.js';
import { ProblemDetailsFilter, classify } from './problem-details.filter.js';

function setup(headers: Record<string, string> = {}, headersSent = false) {
  const translate = vi.fn(
    (key: string, { locale }: { locale: string }) => `${locale}:${key}`,
  );
  const i18n = {
    matchLocale: (tag: string) =>
      tag.toLowerCase().startsWith('pt')
        ? 'pt-BR'
        : tag === 'en'
          ? 'en'
          : undefined,
    translate,
  } as unknown as I18nService;
  const config = { get: () => 100 } as unknown as AppConfigService;
  const filter = new ProblemDetailsFilter(i18n, config);

  const res = {
    headersSent,
    status: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(),
    getHeader: vi.fn(),
    send: vi.fn().mockReturnThis(),
    end: vi.fn(),
  };
  const req = {
    id: 'req-1',
    method: 'GET',
    originalUrl: '/v1/things?x=1',
    url: '/v1/things?x=1',
    headers,
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  const body = () => JSON.parse(res.send.mock.calls[0]![0] as string);
  return { filter, res, host, body, translate };
}

describe('classify', () => {
  it.each([
    [new AppException('CONFLICT'), 'CONFLICT'],
    [new NotFoundException('Cannot GET /x'), 'ROUTE_NOT_FOUND'],
    [new NotFoundException('Payment not found'), 'RESOURCE_NOT_FOUND'],
    [
      new BadRequestException('Unexpected token', {
        cause: { type: 'entity.parse.failed' },
      }),
      'MALFORMED_REQUEST',
    ],
    [
      new HttpException('too large', 413, {
        cause: { type: 'entity.too.large' },
      }),
      'PAYLOAD_TOO_LARGE',
    ],
    [new PayloadTooLargeException(), 'PAYLOAD_TOO_LARGE'],
    [new HttpException('x', HttpStatus.UNAUTHORIZED), 'UNAUTHORIZED'],
    [new HttpException('teapot', 418), 'BAD_REQUEST'],
    [new HttpException('bad gateway', 502), 'INTERNAL_ERROR'],
    [new Error('boom'), 'INTERNAL_ERROR'],
    ['a string', 'INTERNAL_ERROR'],
  ])('%s → %s', (exception, code) => {
    expect(classify(exception).code).toBe(code);
  });

  it('marks only non-HTTP failures as unexpected', () => {
    expect(classify(new Error('boom')).unexpected).toBe(true);
    expect(classify(new AppException('CONFLICT')).unexpected).toBe(false);
  });
});

describe('ProblemDetailsFilter', () => {
  it('writes a Problem Details body with every field', () => {
    const { filter, res, host, body } = setup();
    filter.catch(new AppException('CONFLICT'), host);

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.setHeader).toHaveBeenCalledWith(
      'Content-Type',
      'application/problem+json; charset=utf-8',
    );
    expect(res.setHeader).toHaveBeenCalledWith('Content-Language', 'en');
    expect(body()).toEqual({
      type: 'https://github.com/wesley-rfa/payments-api/blob/main/docs/error-codes.md#conflict',
      title: 'en:errors.CONFLICT.title',
      status: 409,
      detail: 'en:errors.CONFLICT.detail',
      instance: '/v1/things',
      code: 'CONFLICT',
      requestId: 'req-1',
    });
  });

  it('asks for a bearer token on 401 only', () => {
    const unauthorized = setup();
    unauthorized.filter.catch(
      new AppException('UNAUTHORIZED'),
      unauthorized.host,
    );
    expect(unauthorized.res.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer',
    );

    const conflict = setup();
    conflict.filter.catch(new AppException('LAST_ACTIVE_KEY'), conflict.host);
    expect(conflict.res.status).toHaveBeenCalledWith(409);
    expect(conflict.res.setHeader).not.toHaveBeenCalledWith(
      'WWW-Authenticate',
      expect.anything(),
    );
  });

  it('sets Retry-After only when the exception asks for it', () => {
    const unavailable = setup();
    unavailable.filter.catch(
      new AppException('PROVIDER_UNAVAILABLE', {}, { retryAfterSeconds: 1 }),
      unavailable.host,
    );
    expect(unavailable.res.status).toHaveBeenCalledWith(503);
    expect(unavailable.res.setHeader).toHaveBeenCalledWith('Retry-After', '1');
    expect(unavailable.body().code).toBe('PROVIDER_UNAVAILABLE');

    const conflict = setup();
    conflict.filter.catch(
      new AppException('PAYMENT_INVALID_TRANSITION', {
        currentStatus: 'captured',
        action: 'cancel',
      }),
      conflict.host,
    );
    expect(conflict.res.status).toHaveBeenCalledWith(409);
    expect(conflict.res.setHeader).not.toHaveBeenCalledWith(
      'Retry-After',
      expect.anything(),
    );
  });

  it.each([
    [
      'a pool checkout timeout',
      new Error('timeout exceeded when trying to connect'),
    ],
    [
      'a transaction timeout',
      Object.assign(new Error('tx'), { code: 'P2028' }),
    ],
  ])(
    'answers 503 with Retry-After for %s, wherever it happened',
    (_label, error) => {
      const busy = setup();
      busy.filter.catch(error, busy.host);
      expect(busy.res.status).toHaveBeenCalledWith(503);
      expect(busy.res.setHeader).toHaveBeenCalledWith('Retry-After', '1');
      expect(busy.body().code).toBe('SERVICE_UNAVAILABLE');
    },
  );

  it('keeps the cause on an AppException', () => {
    const cause = new Error('lock timeout');
    expect(
      new AppException(
        'SERVICE_UNAVAILABLE',
        {},
        { cause, retryAfterSeconds: 1 },
      ).cause,
    ).toBe(cause);
  });

  it('translates for the client locale and keeps the code', () => {
    const { filter, host, body, res } = setup({
      'accept-language': 'fr;q=0.9, pt-BR;q=0.8',
    });
    filter.catch(new NotFoundException('Cannot GET /v1/things'), host);
    expect(body()).toMatchObject({
      code: 'ROUTE_NOT_FOUND',
      title: 'pt-BR:errors.ROUTE_NOT_FOUND.title',
    });
    expect(res.setHeader).toHaveBeenCalledWith('Content-Language', 'pt-BR');
  });

  it('passes interpolation values to the translation', () => {
    const { filter, host, translate } = setup();
    filter.catch(new NotFoundException('Cannot GET /v1/things'), host);
    expect(translate).toHaveBeenCalledWith('errors.ROUTE_NOT_FOUND.detail', {
      locale: 'en',
      args: expect.objectContaining({
        method: 'GET',
        path: '/v1/things',
        requestId: 'req-1',
        limitKb: 100,
      }),
    });
  });

  it('hides unexpected errors and logs them with the request id', () => {
    const log = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { filter, host, body } = setup();
    const error = new Error('SELECT * FROM secrets failed at /srv/app.js');
    filter.catch(error, host);

    expect(body()).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(body())).not.toContain('secrets');
    expect(log).toHaveBeenCalledWith(
      { requestId: 'req-1', err: error },
      expect.any(String),
    );
    log.mockRestore();
  });

  it('logs errors raised before the HTTP logger ran', () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const { filter, host } = setup();
    filter.catch(
      new HttpException('bad json', 400, {
        cause: { type: 'entity.parse.failed' },
      }),
      host,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'req-1',
        code: 'MALFORMED_REQUEST',
      }),
      expect.any(String),
    );
    warn.mockRestore();
  });

  it('does not write when the response was already sent', () => {
    const { filter, host, res } = setup({}, true);
    filter.catch(new AppException('CONFLICT'), host);
    expect(res.send).not.toHaveBeenCalled();
    expect(res.end).toHaveBeenCalled();
  });
});
