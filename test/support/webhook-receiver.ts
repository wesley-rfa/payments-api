import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ReceivedWebhook {
  path: string;
  headers: IncomingHttpHeaders;
  rawBody: string;
  at: number;
}

export type Responder = (
  req: IncomingMessage,
  res: ServerResponse,
  nth: number,
) => void;

export interface WebhookReceiver {
  /** A URL on this receiver; one path per endpoint keeps them apart. */
  url(path: string): string;
  received(path?: string): ReceivedWebhook[];
  /** How the receiver answers on a path (default: 204). `nth` counts from 1. */
  respond(path: string, responder: Responder): void;
  close(): Promise<void>;
}

/** A local HTTP server standing in for merchants' endpoints. */
export async function startWebhookReceiver(): Promise<WebhookReceiver> {
  const log: ReceivedWebhook[] = [];
  const responders = new Map<string, Responder>();
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const path = req.url ?? '/';
      log.push({
        path,
        headers: req.headers,
        rawBody: Buffer.concat(chunks).toString(),
        at: Date.now(),
      });
      const nth = log.filter((r) => r.path === path).length;
      const responder = responders.get(path);
      if (typeof responder === 'function') responder(req, res, nth);
      else res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: (path) => `http://127.0.0.1:${port}${path}`,
    received: (path) =>
      path === undefined ? [...log] : log.filter((r) => r.path === path),
    respond: (path, responder) => responders.set(path, responder),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * The merchant-side check of contracts/webhook-signature.md, as published
 * there: a test that passes with it shows the contract works as documented.
 */
export function verify(
  rawBody: string,
  header: string,
  secret: string,
  toleranceSeconds = 300,
): boolean {
  const parts = Object.fromEntries(
    header.split(',').map((p) => p.split('=', 2)),
  );
  const t = Number(parts.t);
  if (
    !Number.isInteger(t) ||
    Math.abs(Date.now() / 1000 - t) > toleranceSeconds
  )
    return false;
  const expected = createHmac('sha256', secret)
    .update(`${t}.${rawBody}`)
    .digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
