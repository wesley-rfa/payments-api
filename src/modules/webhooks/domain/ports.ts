import type { WebhookEndpoint } from './webhook-endpoint.js';

export interface EndpointInput {
  url: string;
  eventTypes: string[];
}

export interface EndpointChanges {
  url?: string;
  eventTypes?: string[];
  status?: 'enabled' | 'disabled';
}

/**
 * A merchant's webhook endpoints. Every method is scoped by merchant: another
 * merchant's endpoint, or a deleted one, is "not found" (null).
 */
export abstract class WebhookEndpointRepository {
  /**
   * Creates an endpoint under a per-merchant lock, so the limit holds under
   * concurrent requests. `encryptSecret` receives the new endpoint's id.
   * Returns null when the merchant already has `limit` endpoints.
   */
  abstract create(
    merchantId: string,
    input: EndpointInput,
    limit: number,
    encryptSecret: (endpointId: string) => string,
  ): Promise<WebhookEndpoint | null>;

  /** Newest first, strictly older than `beforeId`. */
  abstract list(
    merchantId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<WebhookEndpoint[]>;

  abstract find(
    merchantId: string,
    id: string,
  ): Promise<WebhookEndpoint | null>;

  abstract update(
    merchantId: string,
    id: string,
    changes: EndpointChanges,
  ): Promise<WebhookEndpoint | null>;

  abstract rotateSecret(
    merchantId: string,
    id: string,
    encryptSecret: (endpointId: string) => string,
  ): Promise<WebhookEndpoint | null>;

  /** Soft delete: wipes the secret and cancels pending deliveries. False if not found. */
  abstract delete(merchantId: string, id: string): Promise<boolean>;
}
