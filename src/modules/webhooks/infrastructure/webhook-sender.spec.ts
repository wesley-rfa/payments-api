import { createHmac } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AppConfigService } from '../../../config/app-config.service.js';
import {
  MAX_RESPONSE_BYTES,
  safeLookup,
  WebhookSender,
} from './webhook-sender.js';

interface Received {
  headers: IncomingMessage['headers'];
  body: string;
  path: string;
}

const senderWith = (settings: Record<string, unknown> = {}) => {
  const values: Record<string, unknown> = {
    WEBHOOK_ALLOW_HTTP: true,
    WEBHOOK_ALLOWED_PRIVATE_HOSTS: ['127.0.0.1'],
    WEBHOOK_TIMEOUT_MS: 400,
    ...settings,
  };
  return new WebhookSender({
    get: (key: string) => values[key],
  } as unknown as AppConfigService);
};

describe('WebhookSender (local receiver)', () => {
  let server: Server;
  let base: string;
  let received: Received[];
  let handler: (req: IncomingMessage, res: ServerResponse) => void;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        received.push({ headers: req.headers, body, path: req.url ?? '' });
        handler(req, res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    received = [];
    handler = (_req, res) => res.writeHead(204).end();
  });

  const request = (path = '/hooks') => ({
    deliveryId: 'dl-1',
    eventId: 'evt-1',
    eventType: 'payment.created',
    url: `${base}${path}`,
    secret: 'whsec_test',
    body: '{"id":"evt-1","type":"payment.created"}',
  });

  it('posts the exact body with a valid signature and the event headers', async () => {
    const outcome = await senderWith().send(request());
    expect(outcome).toEqual({ ok: true, statusCode: 204 });
    const [{ headers, body }] = received as [Received];
    expect(body).toBe(request().body);
    expect(headers['content-type']).toBe('application/json');
    expect(headers['user-agent']).toBe('payments-api-webhooks/1');
    expect(headers['payments-event-id']).toBe('evt-1');
    expect(headers['payments-event-type']).toBe('payment.created');
    expect(headers['payments-delivery-id']).toBe('dl-1');
    const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(
      headers['payments-signature'] as string,
    )!;
    const expected = createHmac('sha256', 'whsec_test')
      .update(`${match[1]}.${body}`)
      .digest('hex');
    expect(match[2]).toBe(expected);
    expect(Math.abs(Number(match[1]) - Date.now() / 1000)).toBeLessThan(5);
  });

  it('counts a non-2xx status as a failure', async () => {
    handler = (_req, res) => res.writeHead(500).end('boom');
    expect(await senderWith().send(request())).toEqual({
      ok: false,
      statusCode: 500,
      error: null,
    });
  });

  it('does not follow a redirect', async () => {
    handler = (req, res) =>
      req.url === '/hooks'
        ? res.writeHead(302, { location: `${base}/elsewhere` }).end()
        : res.writeHead(200).end();
    const outcome = await senderWith().send(request());
    expect(outcome).toEqual({
      ok: false,
      statusCode: 302,
      error: 'redirect not followed',
    });
    expect(received.map((r) => r.path)).toEqual(['/hooks']);
  });

  it('cuts an endpoint that does not answer in time', async () => {
    handler = () => undefined;
    const started = Date.now();
    const outcome = await senderWith().send(request());
    expect(outcome).toEqual({
      ok: false,
      statusCode: null,
      error: 'timeout after 400 ms',
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('cuts a receiver that trickles its body past the deadline', async () => {
    handler = (_req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write('x'), 50);
      res.on('close', () => clearInterval(timer));
    };
    const started = Date.now();
    const outcome = await senderWith().send(request());
    expect(outcome).toMatchObject({
      ok: false,
      statusCode: 200,
      error: 'timeout after 400 ms',
    });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('reads at most 64 KiB of a large response and still succeeds', async () => {
    handler = (_req, res) => {
      res.writeHead(200);
      res.write(Buffer.alloc(MAX_RESPONSE_BYTES * 4, 'a'));
      // never ends: the sender stops reading and closes it
    };
    expect(await senderWith().send(request())).toEqual({
      ok: true,
      statusCode: 200,
    });
  });

  it('stops when the caller aborts', async () => {
    handler = () => undefined;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const outcome = await senderWith({ WEBHOOK_TIMEOUT_MS: 5_000 }).send(
      request(),
      controller.signal,
    );
    expect(outcome).toEqual({ ok: false, statusCode: null, error: 'aborted' });
  });

  it('refuses a private IP literal without connecting', async () => {
    const outcome = await senderWith({
      WEBHOOK_ALLOWED_PRIVATE_HOSTS: [],
    }).send(request());
    expect(outcome).toEqual({
      ok: false,
      statusCode: null,
      error: 'url not allowed: private or reserved address',
    });
    expect(received).toEqual([]);
  });

  it('refuses a URL the policy no longer allows', async () => {
    const outcome = await senderWith({ WEBHOOK_ALLOW_HTTP: false }).send(
      request(),
    );
    expect(outcome).toEqual({
      ok: false,
      statusCode: null,
      error: 'url not allowed: scheme must be https',
    });
    expect(received).toEqual([]);
  });

  it('resolves host names itself and refuses one that resolves to a private address', async () => {
    const sender = senderWith({ WEBHOOK_ALLOWED_PRIVATE_HOSTS: [] });
    Object.assign(sender, {
      resolve: (
        _h: string,
        _o: unknown,
        cb: (e: null, a: LookupAddress[]) => void,
      ) => cb(null, [{ address: '127.0.0.1', family: 4 }]),
    });
    const port = new URL(base).port;
    const outcome = await sender.send({
      ...request(),
      url: `http://hooks.example.test:${port}/x`,
    });
    expect(outcome).toEqual({
      ok: false,
      statusCode: null,
      error: 'blocked address',
    });
    expect(received).toEqual([]);
  });

  it('connects to the address its own lookup checked', async () => {
    const sender = senderWith({
      WEBHOOK_ALLOWED_PRIVATE_HOSTS: ['hooks.example.test'],
    });
    Object.assign(sender, {
      resolve: (
        _h: string,
        _o: unknown,
        cb: (e: null, a: LookupAddress[]) => void,
      ) => cb(null, [{ address: '127.0.0.1', family: 4 }]),
    });
    const port = new URL(base).port;
    const outcome = await sender.send({
      ...request(),
      url: `http://hooks.example.test:${port}/named`,
    });
    expect(outcome).toEqual({ ok: true, statusCode: 204 });
    expect(received.map((r) => r.path)).toEqual(['/named']);
  });

  it('reports a refused connection', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, '127.0.0.1', resolve),
    );
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));
    const outcome = await senderWith().send({
      ...request(),
      url: `http://127.0.0.1:${port}/x`,
    });
    expect(outcome).toEqual({
      ok: false,
      statusCode: null,
      error: 'ECONNREFUSED',
    });
  });
});

describe('safeLookup', () => {
  const resolver =
    (addresses: LookupAddress[]) =>
    (
      _host: string,
      _options: unknown,
      callback: (e: null, a: LookupAddress[]) => void,
    ) =>
      callback(null, addresses);
  const run = (
    allowPrivate: boolean,
    addresses: LookupAddress[],
    all = false,
  ) =>
    new Promise<unknown[]>((resolve) => {
      const lookup = safeLookup(
        allowPrivate,
        resolver(addresses),
      ) as unknown as (
        h: string,
        o: object,
        cb: (...args: unknown[]) => void,
      ) => void;
      lookup('hooks.example', { all }, (...args) => resolve(args));
    });

  it('refuses a host when any of its addresses is private (DNS rebinding)', async () => {
    const [error] = await run(false, [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    expect((error as Error).message).toBe('blocked address');
  });

  it('refuses IPv6 forms that carry private IPv4 addresses', async () => {
    for (const address of ['::ffff:10.0.0.1', '64:ff9b::a00:1', 'fd00::1']) {
      const [error] = await run(false, [{ address, family: 6 }]);
      expect((error as Error).message).toBe('blocked address');
    }
  });

  it('returns the checked public address, one or all', async () => {
    const addresses = [
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1::1', family: 6 },
    ];
    expect(await run(false, addresses)).toEqual([null, '93.184.216.34', 4]);
    expect(await run(false, addresses, true)).toEqual([null, addresses]);
  });

  it('lets an allowed private host through', async () => {
    expect(await run(true, [{ address: '172.17.0.1', family: 4 }])).toEqual([
      null,
      '172.17.0.1',
      4,
    ]);
  });
});
