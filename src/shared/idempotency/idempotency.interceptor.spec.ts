import type { CallHandler, ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { AppException } from '../errors/app.exception.js';
import { ValidationProblemException } from '../errors/validation-problem.exception.js';
import type { Principal } from '../auth/principal.js';
import { fingerprint } from './fingerprint.js';
import {
  IdempotencyInterceptor,
  IDEMPOTENCY_WAIT,
} from './idempotency.interceptor.js';
import {
  type ClaimResult,
  IdempotencyStore,
  type IdempotencyRecordView,
} from './idempotency.store.js';
import {
  IDEMPOTENCY_KEY_PROPERTY,
  type IdempotentOptions,
} from './idempotent.decorator.js';

interface Row extends IdempotencyRecordView {
  token: string | null;
}

/** Same rules as the Postgres store, without staleness or expiry. */
class MemoryStore extends IdempotencyStore {
  rows = new Map<string, Row>();
  completeFails = false;
  private seq = 0;

  claim(scope: string, key: string, fp: string): Promise<ClaimResult> {
    const id = `${scope}|${key}`;
    if (this.rows.has(id)) return Promise.resolve({ owned: false });
    const token = `t${(this.seq += 1)}`;
    this.rows.set(id, {
      id,
      fingerprint: fp,
      state: 'in_progress',
      responseStatus: null,
      responseBody: null,
      token,
    });
    return Promise.resolve({ owned: true, id, token });
  }
  find(scope: string, key: string) {
    return Promise.resolve(this.rows.get(`${scope}|${key}`) ?? null);
  }
  complete(id: string, token: string, status: number, body: string | null) {
    if (this.completeFails) return Promise.reject(new Error('db down'));
    const row = this.rows.get(id);
    if (!row || row.token !== token) return Promise.resolve(false);
    Object.assign(row, {
      state: 'completed',
      responseStatus: status,
      responseBody: body,
      token: null,
    });
    return Promise.resolve(true);
  }
  release(id: string, token: string) {
    if (this.rows.get(id)?.token === token) this.rows.delete(id);
    return Promise.resolve();
  }
  purgeExpired() {
    return Promise.resolve(0);
  }
}

const MERCHANT: Principal = {
  kind: 'merchant',
  merchantId: 'm-1',
  apiKeyId: 'k-1',
};
const BODY = { amount: 1050, currency: 'BRL' };
const FP = fingerprint('POST', '/v1/payments', BODY);

function setup(options: IdempotentOptions | undefined, headers = {}) {
  const store = new MemoryStore();
  const reflector = { get: () => options } as unknown as Reflector;
  const interceptor = new IdempotencyInterceptor(reflector, store);
  let clock = 0;
  const pauses: number[] = [];
  interceptor.now = () => clock;
  interceptor.wait = (ms: number) => {
    pauses.push(ms);
    clock += ms;
    return Promise.resolve();
  };
  const req: Record<PropertyKey, unknown> = {
    method: 'POST',
    path: '/v1/payments',
    body: BODY,
    headers: { 'idempotency-key': 'order-1', ...headers },
    principal: MERCHANT,
  };
  const resHeaders: Record<string, string> = {};
  const res = {
    statusCode: 201,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      resHeaders[name] = value;
    },
  };
  const context = {
    getHandler: () => () => undefined,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ExecutionContext;
  const run = (handle: CallHandler['handle']) =>
    lastValueFrom(interceptor.intercept(context, { handle }), {
      defaultValue: undefined,
    });
  return { store, req, res, resHeaders, run, pauses };
}

const scopeKey = 'merchant:m-1|order-1';

describe('IdempotencyInterceptor', () => {
  it('does nothing on handlers without @Idempotent()', async () => {
    const { store, run } = setup(undefined);
    await expect(run(() => of('ok'))).resolves.toBe('ok');
    expect(store.rows.size).toBe(0);
  });

  it('passes through without the header when the key is optional', async () => {
    const { store, req, run } = setup({});
    delete (req.headers as Record<string, unknown>)['idempotency-key'];
    await expect(run(() => of('ok'))).resolves.toBe('ok');
    expect(store.rows.size).toBe(0);
  });

  it('requires the header when the key is required', async () => {
    const { req, run } = setup({ required: true });
    delete (req.headers as Record<string, unknown>)['idempotency-key'];
    await expect(run(() => of('ok'))).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REQUIRED',
    });
  });

  it.each(['', 'x'.repeat(256), 'café'])(
    'rejects the invalid key %j on headers.idempotency-key',
    async (key) => {
      const { run } = setup({}, { 'idempotency-key': key });
      const error = await run(() => of('ok')).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationProblemException);
      const problem = error as ValidationProblemException;
      expect(problem.part).toBe('headers');
      expect(problem.issues[0]?.path).toEqual(['idempotency-key']);
    },
  );

  it('runs the handler once as owner and stores its 2xx result as text', async () => {
    const { store, req, run } = setup({ required: true });
    const handle = vi.fn(() => of({ id: 'p1', amount: 1050 }));
    await expect(run(handle)).resolves.toEqual({ id: 'p1', amount: 1050 });
    expect(handle).toHaveBeenCalledOnce();
    expect(req[IDEMPOTENCY_KEY_PROPERTY]).toBe('order-1');
    expect(store.rows.get(scopeKey)).toMatchObject({
      state: 'completed',
      fingerprint: FP,
      responseStatus: 201,
      responseBody: '{"id":"p1","amount":1050}',
    });
  });

  it('stores what `stored` returns, while the client gets the full body', async () => {
    const { store, run } = setup({ stored: () => ({ key: null }) });
    await expect(run(() => of({ key: 'secret' }))).resolves.toEqual({
      key: 'secret',
    });
    expect(store.rows.get(scopeKey)?.responseBody).toBe('{"key":null}');
  });

  it('stores null for a response without a body', async () => {
    const { store, res, run } = setup({});
    res.statusCode = 204;
    await run(() => of(undefined));
    expect(store.rows.get(scopeKey)).toMatchObject({
      responseStatus: 204,
      responseBody: null,
    });
  });

  it('releases the key when the handler fails with a known error', async () => {
    const { store, run } = setup({});
    const error = new AppException('VALIDATION_FAILED');
    await expect(run(() => throwError(() => error))).rejects.toBe(error);
    expect(store.rows.size).toBe(0);
  });

  it('keeps the key locked when the handler fails unexpectedly', async () => {
    const { store, run } = setup({});
    await expect(
      run(() => throwError(() => new Error('lost'))),
    ).rejects.toThrow('lost');
    expect(store.rows.get(scopeKey)?.state).toBe('in_progress');
  });

  it('releases the key when the database was too busy (nothing committed)', async () => {
    const { store, run } = setup({});
    const busy = new Error('timeout exceeded when trying to connect');
    await expect(run(() => throwError(() => busy))).rejects.toBe(busy);
    expect(store.rows.size).toBe(0);
  });

  it('still answers when the result cannot be stored', async () => {
    const { store, run } = setup({});
    store.completeFails = true;
    await expect(run(() => of({ id: 'p1' }))).resolves.toEqual({ id: 'p1' });
  });

  it('replays a completed result without running the handler', async () => {
    const { store, res, resHeaders, run } = setup({});
    store.rows.set(scopeKey, {
      id: scopeKey,
      fingerprint: FP,
      state: 'completed',
      responseStatus: 201,
      responseBody: '{"id":"p1"}',
      token: null,
    });
    res.statusCode = 200;
    const handle = vi.fn(() => of('never'));
    await expect(run(handle)).resolves.toEqual({ id: 'p1' });
    expect(handle).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(201);
    expect(resHeaders['Idempotent-Replayed']).toBe('true');
  });

  it('replays a stored 204 with no body', async () => {
    const { store, res, run } = setup({});
    store.rows.set(scopeKey, {
      id: scopeKey,
      fingerprint: FP,
      state: 'completed',
      responseStatus: 204,
      responseBody: null,
      token: null,
    });
    await expect(run(() => of('never'))).resolves.toBeUndefined();
    expect(res.statusCode).toBe(204);
  });

  it.each(['in_progress', 'completed'] as const)(
    'rejects a different request on a key %s',
    async (state) => {
      const { store, run } = setup({});
      store.rows.set(scopeKey, {
        id: scopeKey,
        fingerprint: 'f'.repeat(64),
        state,
        responseStatus: null,
        responseBody: null,
        token: 't',
      });
      await expect(run(() => of('never'))).rejects.toMatchObject({
        code: 'IDEMPOTENCY_KEY_MISMATCH',
      });
    },
  );

  it('waits for the owner and replays its result', async () => {
    const { store, run } = setup({});
    const row: Row = {
      id: scopeKey,
      fingerprint: FP,
      state: 'in_progress',
      responseStatus: null,
      responseBody: null,
      token: 't',
    };
    store.rows.set(scopeKey, row);
    let finds = 0;
    const find = store.find.bind(store);
    store.find = (scope, key) => {
      finds += 1;
      if (finds === 3) {
        Object.assign(row, {
          state: 'completed',
          responseStatus: 201,
          responseBody: '{"id":"p1"}',
        });
      }
      return find(scope, key);
    };
    await expect(run(() => of('never'))).resolves.toEqual({ id: 'p1' });
  });

  it('answers 409 with Retry-After when the owner is still running after 10 s', async () => {
    const { store, resHeaders, pauses, run } = setup({});
    store.rows.set(scopeKey, {
      id: scopeKey,
      fingerprint: FP,
      state: 'in_progress',
      responseStatus: null,
      responseBody: null,
      token: 't',
    });
    const handle = vi.fn(() => of('never'));
    const error = await run(handle).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'IDEMPOTENCY_KEY_IN_PROGRESS' });
    expect(resHeaders['Retry-After']).toBe('1');
    expect(handle).not.toHaveBeenCalled();
    // Polls back off from 50 ms to at most 250 ms, within the 10 s budget.
    expect(pauses.slice(0, 4)).toEqual([50, 100, 200, 250]);
    expect(Math.max(...pauses)).toBe(250);
    const waited = pauses.reduce((a, b) => a + b, 0);
    expect(waited).toBeGreaterThanOrEqual(IDEMPOTENCY_WAIT.budgetMs);
    expect(waited).toBeLessThan(IDEMPOTENCY_WAIT.budgetMs + 250);
  });

  it('runs the request itself when the owner released the key meanwhile', async () => {
    const { store, run } = setup({});
    store.rows.set(scopeKey, {
      id: scopeKey,
      fingerprint: FP,
      state: 'in_progress',
      responseStatus: null,
      responseBody: null,
      token: 't',
    });
    const find = store.find.bind(store);
    store.find = async (scope, key) => {
      const row = await find(scope, key);
      store.rows.delete(scopeKey); // the owner failed and released
      return row;
    };
    const handle = vi.fn(() => of({ id: 'p2' }));
    await expect(run(handle)).resolves.toEqual({ id: 'p2' });
    expect(handle).toHaveBeenCalledOnce();
  });

  it('scopes keys by caller', async () => {
    const first = setup({});
    await first.run(() => of({ n: 1 }));
    expect([...first.store.rows.keys()]).toEqual(['merchant:m-1|order-1']);

    const operator = setup({});
    operator.req.principal = { kind: 'operator' };
    await operator.run(() => of({ n: 2 }));
    expect([...operator.store.rows.keys()]).toEqual(['operator|order-1']);
  });
});
