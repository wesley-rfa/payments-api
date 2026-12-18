import type { WebhookDelivery } from './webhook-delivery.js';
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

/** A delivery claimed for one attempt, with what is needed to send it. */
export interface ClaimedDelivery {
  id: string;
  endpointId: string;
  merchantId: string;
  eventId: string;
  eventType: string;
  body: string;
  correlationId: string | null;
  /** Attempts made before this one. */
  attempts: number;
  url: string;
  secretCiphertext: string;
  leaseToken: string;
}

export interface ClaimOptions {
  /** How many deliveries to claim at most (free worker slots). */
  limit: number;
  leaseMs: number;
  /** Active leases allowed per endpoint, across all instances. */
  maxInFlightPerEndpoint: number;
}

export interface AttemptRecord {
  at: Date;
  statusCode: number | null;
  error: string | null;
  next:
    | { status: 'delivered' }
    | { status: 'dead' }
    | { status: 'pending'; retryInMs: number };
}

export abstract class WebhookDeliveryRepository {
  /** Leases due deliveries of enabled endpoints (research R4). */
  abstract claim(options: ClaimOptions): Promise<ClaimedDelivery[]>;

  /**
   * Records an attempt, only if the lease is still this one and the delivery
   * is still pending. False when a later claim, a resend or a cancel won.
   */
  abstract recordAttempt(
    id: string,
    leaseToken: string,
    record: AttemptRecord,
  ): Promise<boolean>;

  /** An endpoint's deliveries, newest first, strictly older than `beforeId`. */
  abstract listForEndpoint(
    merchantId: string,
    endpointId: string,
    beforeId: string | null,
    limit: number,
  ): Promise<WebhookDelivery[]>;

  /** A delivery of the merchant whose endpoint is not deleted, or null. */
  abstract find(
    merchantId: string,
    id: string,
  ): Promise<WebhookDelivery | null>;

  /**
   * Makes a delivered or dead delivery pending again, with its attempts from
   * zero and due now. Null when it is not delivered or dead (or not found).
   */
  abstract resend(
    merchantId: string,
    id: string,
  ): Promise<WebhookDelivery | null>;

  /** Deletes up to `limit` finished deliveries last changed before `before`. */
  abstract purgeFinished(before: Date, limit: number): Promise<number>;

  /** Cancels up to `limit` pending deliveries whose endpoint is deleted. */
  abstract cancelOrphaned(limit: number): Promise<number>;

  /** Gives back claimed leases that will not be attempted (shutdown). */
  abstract release(leases: { id: string; leaseToken: string }[]): Promise<void>;
}
