import { Injectable } from '@nestjs/common';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction, Socket } from 'node:net';
import { AppConfigService } from '../../../config/app-config.service.js';
import type { AttemptOutcome } from '../domain/backoff.js';
import {
  DELIVERY_ID_HEADER,
  EVENT_ID_HEADER,
  EVENT_TYPE_HEADER,
  SIGNATURE_HEADER,
  signatureHeader,
  WEBHOOK_USER_AGENT,
} from '../domain/signature.js';
import {
  checkUrl,
  hostOf,
  isBlockedAddress,
  type UrlPolicyOptions,
} from '../domain/url-policy.js';

/** At most this much of a response body is read, then the rest is dropped (research R5). */
export const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_ERROR_LENGTH = 500;
const BLOCKED = 'blocked address';

export interface WebhookRequest {
  deliveryId: string;
  eventId: string;
  eventType: string;
  url: string;
  secret: string;
  body: string;
}

export type Resolve = (
  hostname: string,
  options: { all: true; family?: number },
  callback: (
    error: NodeJS.ErrnoException | null,
    addresses: LookupAddress[],
  ) => void,
) => void;

class BlockedAddressError extends Error {
  readonly code = 'EBLOCKED';
  constructor() {
    super(BLOCKED);
  }
}

/**
 * A DNS lookup that resolves every address of the host and fails if any is
 * blocked. The connection uses the answer it checked, so the host cannot
 * resolve to a public address for the check and a private one for the
 * connection (DNS rebinding).
 */
export function safeLookup(
  allowPrivate: boolean,
  resolve: Resolve = dnsLookup as unknown as Resolve,
): LookupFunction {
  const lookup = (
    hostname: string,
    options: { all?: boolean; family?: number },
    callback: (...args: unknown[]) => void,
  ) => {
    resolve(
      hostname,
      { all: true, family: options.family },
      (error, addresses) => {
        if (error) return callback(error);
        if (addresses.length === 0)
          return callback(new Error(`no address for ${hostname}`));
        if (!allowPrivate && addresses.some((a) => isBlockedAddress(a.address)))
          return callback(new BlockedAddressError());
        if (options.all) return callback(null, addresses);
        return callback(null, addresses[0]!.address, addresses[0]!.family);
      },
    );
  };
  return lookup as unknown as LookupFunction;
}

const fail = (
  statusCode: number | null,
  error: string | null,
): AttemptOutcome => ({
  ok: false,
  statusCode,
  error: error?.slice(0, MAX_ERROR_LENGTH) ?? null,
});

/**
 * Sends one signed webhook request (feature 005, research R2, R5 and R6). It
 * never throws: every problem is a failed attempt. Redirects are not followed,
 * one deadline covers the whole exchange, and private addresses are refused
 * before and while connecting.
 */
@Injectable()
export class WebhookSender {
  private readonly policy: UrlPolicyOptions;
  private readonly timeoutMs: number;
  // Own agents, never the global ones: an environment proxy cannot bypass the checks.
  private readonly agents = {
    'http:': new http.Agent({ keepAlive: false }),
    'https:': new https.Agent({ keepAlive: false }),
  };

  /** `resolve` is replaceable for tests: the DNS answer a host name gets. */
  private resolve: Resolve = dnsLookup as unknown as Resolve;

  constructor(config: AppConfigService) {
    this.policy = {
      allowHttp: config.get('WEBHOOK_ALLOW_HTTP'),
      allowedPrivateHosts: config.get('WEBHOOK_ALLOWED_PRIVATE_HOSTS'),
    };
    this.timeoutMs = config.get('WEBHOOK_TIMEOUT_MS');
  }

  send(input: WebhookRequest, external?: AbortSignal): Promise<AttemptOutcome> {
    const check = checkUrl(input.url, this.policy);
    if (!check.ok)
      return Promise.resolve(fail(null, `url not allowed: ${check.detail}`));
    const { url } = check;
    const host = hostOf(url);
    const allowPrivate = this.policy.allowedPrivateHosts.includes(host);
    // checkUrl refused blocked IP literals (they never go through lookup);
    // host names are checked by safeLookup and on connect.

    const timeout = AbortSignal.timeout(this.timeoutMs);
    const signal = external ? AbortSignal.any([timeout, external]) : timeout;
    const describe = (error: unknown): string => {
      if (timeout.aborted) return `timeout after ${this.timeoutMs} ms`;
      if (external?.aborted) return 'aborted';
      const { code, message } = error as NodeJS.ErrnoException;
      return code === 'EBLOCKED' ? BLOCKED : (code ?? message);
    };
    const client = url.protocol === 'https:' ? https : http;

    return new Promise((resolve) => {
      let status: number | null = null;
      let settled = false;
      const done = (outcome: AttemptOutcome) => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };
      const req = client.request(
        url,
        {
          method: 'POST',
          agent: this.agents[url.protocol as 'http:' | 'https:'],
          lookup: safeLookup(allowPrivate, this.resolve),
          signal,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(input.body),
            'user-agent': WEBHOOK_USER_AGENT,
            [SIGNATURE_HEADER]: signatureHeader(
              input.secret,
              input.body,
              new Date(),
            ),
            [EVENT_ID_HEADER]: input.eventId,
            [EVENT_TYPE_HEADER]: input.eventType,
            [DELIVERY_ID_HEADER]: input.deliveryId,
          },
        },
        (res) => {
          const code = res.statusCode ?? 0;
          status = code;
          const finish = () =>
            done(
              code >= 200 && code < 300
                ? { ok: true, statusCode: code }
                : fail(
                    code,
                    code >= 300 && code < 400 ? 'redirect not followed' : null,
                  ),
            );
          let read = 0;
          res.on('data', (chunk: Buffer) => {
            read += chunk.length;
            if (read >= MAX_RESPONSE_BYTES) {
              finish();
              res.destroy();
            }
          });
          res.on('end', finish);
          res.on('error', (error) => done(fail(status, describe(error))));
          res.on('close', () => {
            if (!res.complete)
              done(fail(status, describe(new Error('response cut short'))));
          });
        },
      );
      // Last guard: the address actually connected to.
      req.on('socket', (socket: Socket) => {
        socket.once('connect', () => {
          const remote = socket.remoteAddress;
          if (remote && !allowPrivate && isBlockedAddress(remote))
            req.destroy(new BlockedAddressError());
        });
      });
      req.on('error', (error) => done(fail(status, describe(error))));
      req.end(input.body);
    });
  }
}
