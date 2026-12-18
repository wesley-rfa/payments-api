/** Events an endpoint can subscribe to: payment (feature 004) and refund (feature 006) types. */
export const WEBHOOK_EVENT_TYPES = [
  'payment.created',
  'payment.authorized',
  'payment.failed',
  'payment.captured',
  'payment.canceled',
  'payment.refunded',
  'refund.created',
  'refund.succeeded',
  'refund.failed',
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** Subscribes to every event type, including types added later (feature 006 refunds). */
export const ALL_EVENTS = '*';
export type EventSubscription =
  readonly [typeof ALL_EVENTS] | readonly WebhookEventType[];

/** Technical limit of endpoints per merchant (FR-016, open question 19). */
export const MAX_ENDPOINTS_PER_MERCHANT = 10;
export const MAX_URL_LENGTH = 2048;

export type EndpointStatus = 'enabled' | 'disabled';

export interface WebhookEndpoint {
  id: string;
  merchantId: string;
  url: string;
  eventTypes: string[];
  status: EndpointStatus;
  createdAt: Date;
  updatedAt: Date;
}

/** Whether an endpoint subscribed with `eventTypes` receives an event of `type`. */
export const subscribesTo = (
  eventTypes: readonly string[],
  type: string,
): boolean => eventTypes.includes(ALL_EVENTS) || eventTypes.includes(type);
