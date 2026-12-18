import type { WebhookEndpoint } from '../domain/webhook-endpoint.js';

/** Never contains the secret (FR-010). */
export interface EndpointView {
  id: string;
  url: string;
  eventTypes: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
}

/** Creation and rotation only: the one time the secret is shown. */
export interface EndpointWithSecretView extends EndpointView {
  secret: string | null;
}

export const toEndpointView = (endpoint: WebhookEndpoint): EndpointView => ({
  id: endpoint.id,
  url: endpoint.url,
  eventTypes: endpoint.eventTypes,
  status: endpoint.status,
  createdAt: endpoint.createdAt.toISOString(),
  updatedAt: endpoint.updatedAt.toISOString(),
});

export const toEndpointWithSecretView = (
  endpoint: WebhookEndpoint,
  secret: string,
): EndpointWithSecretView => ({ ...toEndpointView(endpoint), secret });

/**
 * The copy of a response stored for idempotent replays: the secret is withheld
 * (`secret: null`), so it is never stored in plain text (FR-015, SC-009). A
 * client that lost a rotation answer rotates again.
 */
export function withoutWebhookSecret(body: unknown): unknown {
  if (typeof body !== 'object' || body === null || !('secret' in body))
    return body;
  return { ...body, secret: null };
}
