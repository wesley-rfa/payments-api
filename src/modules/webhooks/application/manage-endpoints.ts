import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../../../config/app-config.service.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import { type Page, toPage } from '../../../shared/pagination/cursor.js';
import {
  type EndpointChanges,
  WebhookEndpointRepository,
} from '../domain/ports.js';
import { checkUrl, type UrlPolicyOptions } from '../domain/url-policy.js';
import {
  ALL_EVENTS,
  MAX_ENDPOINTS_PER_MERCHANT,
  type WebhookEndpoint,
} from '../domain/webhook-endpoint.js';
import {
  generateWebhookSecret,
  SecretBox,
} from '../infrastructure/secret-box.js';

export interface EndpointWithSecret {
  endpoint: WebhookEndpoint;
  /** Returned once; only its ciphertext is stored. */
  secret: string;
}

/** A merchant's webhook endpoints (feature 005, US1 and US4). */
@Injectable()
export class ManageWebhookEndpoints {
  private readonly policy: UrlPolicyOptions;

  constructor(
    private readonly endpoints: WebhookEndpointRepository,
    private readonly secrets: SecretBox,
    config: AppConfigService,
  ) {
    this.policy = {
      allowHttp: config.get('WEBHOOK_ALLOW_HTTP'),
      allowedPrivateHosts: config.get('WEBHOOK_ALLOWED_PRIVATE_HOSTS'),
    };
  }

  async create(
    merchantId: string,
    input: { url: string; eventTypes?: string[] },
  ): Promise<EndpointWithSecret> {
    const url = this.allowedUrl(input.url);
    const secret = generateWebhookSecret();
    const endpoint = await this.endpoints.create(
      merchantId,
      { url, eventTypes: input.eventTypes ?? [ALL_EVENTS] },
      MAX_ENDPOINTS_PER_MERCHANT,
      (id) => this.secrets.encrypt(secret, id),
    );
    if (!endpoint)
      throw new AppException('WEBHOOK_ENDPOINT_LIMIT', {
        limit: MAX_ENDPOINTS_PER_MERCHANT,
      });
    return { endpoint, secret };
  }

  async list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<Page<WebhookEndpoint>> {
    return toPage(
      await this.endpoints.list(merchantId, beforeId, limit + 1),
      limit,
    );
  }

  async get(merchantId: string, id: string): Promise<WebhookEndpoint> {
    return found(await this.endpoints.find(merchantId, id));
  }

  async update(
    merchantId: string,
    id: string,
    changes: EndpointChanges,
  ): Promise<WebhookEndpoint> {
    const checked =
      changes.url === undefined
        ? changes
        : { ...changes, url: this.allowedUrl(changes.url) };
    return found(await this.endpoints.update(merchantId, id, checked));
  }

  /** Replaces the secret at once (like API keys, decision 025; open question 18). */
  async rotateSecret(
    merchantId: string,
    id: string,
  ): Promise<EndpointWithSecret> {
    const secret = generateWebhookSecret();
    const endpoint = found(
      await this.endpoints.rotateSecret(merchantId, id, (endpointId) =>
        this.secrets.encrypt(secret, endpointId),
      ),
    );
    return { endpoint, secret };
  }

  async delete(merchantId: string, id: string): Promise<void> {
    if (!(await this.endpoints.delete(merchantId, id)))
      throw new AppException('RESOURCE_NOT_FOUND');
  }

  private allowedUrl(raw: string): string {
    const result = checkUrl(raw, this.policy);
    if (!result.ok)
      throw new AppException('WEBHOOK_URL_NOT_ALLOWED', {
        reason: result.detail,
      });
    return raw;
  }
}

function found(endpoint: WebhookEndpoint | null): WebhookEndpoint {
  if (!endpoint) throw new AppException('RESOURCE_NOT_FOUND');
  return endpoint;
}
