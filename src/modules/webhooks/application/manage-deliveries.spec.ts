import { AppException } from '../../../shared/errors/app.exception.js';
import type {
  WebhookDeliveryRepository,
  WebhookEndpointRepository,
} from '../domain/ports.js';
import type { WebhookDelivery } from '../domain/webhook-delivery.js';
import { toDeliveryView } from '../http/delivery-views.js';
import { ManageWebhookDeliveries } from './manage-deliveries.js';

const delivery = (fields: Partial<WebhookDelivery> = {}): WebhookDelivery => ({
  id: 'dl-1',
  endpointId: 'ep-1',
  eventId: 'evt-1',
  eventType: 'payment.created',
  status: 'dead',
  attempts: 10,
  nextAttemptAt: new Date('2026-12-18T10:00:00Z'),
  lastAttemptAt: new Date('2026-12-18T09:00:00Z'),
  lastStatusCode: 500,
  lastError: null,
  deliveredAt: null,
  createdAt: new Date('2026-12-18T08:00:00Z'),
  updatedAt: new Date('2026-12-18T09:00:00Z'),
  ...fields,
});

function setup() {
  const deliveries = {
    listForEndpoint: vi.fn().mockResolvedValue([delivery()]),
    find: vi.fn().mockResolvedValue(delivery()),
    resend: vi
      .fn()
      .mockResolvedValue(delivery({ status: 'pending', attempts: 0 })),
  };
  const endpoints = { find: vi.fn().mockResolvedValue({ id: 'ep-1' }) };
  const manage = new ManageWebhookDeliveries(
    deliveries as unknown as WebhookDeliveryRepository,
    endpoints as unknown as WebhookEndpointRepository,
  );
  return { manage, deliveries, endpoints };
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: unknown) => (error instanceof AppException ? error.code : error),
  );

describe('ManageWebhookDeliveries', () => {
  it('lists the deliveries of an endpoint of the merchant, and 404s otherwise', async () => {
    const { manage, deliveries, endpoints } = setup();
    expect(
      (await manage.listForEndpoint('m-1', 'ep-1', null, 20)).data,
    ).toHaveLength(1);
    expect(deliveries.listForEndpoint).toHaveBeenCalledWith(
      'm-1',
      'ep-1',
      null,
      21,
    );
    endpoints.find.mockResolvedValueOnce(null);
    expect(await codeOf(manage.listForEndpoint('m-1', 'ep-x', null, 20))).toBe(
      'RESOURCE_NOT_FOUND',
    );
  });

  it('resends a finished delivery', async () => {
    const { manage } = setup();
    expect(await manage.resend('m-1', 'dl-1')).toMatchObject({
      status: 'pending',
      attempts: 0,
    });
  });

  it('answers 409 for a pending delivery and 404 for one it cannot see', async () => {
    const { manage, deliveries } = setup();
    deliveries.resend.mockResolvedValue(null);
    deliveries.find.mockResolvedValueOnce(delivery({ status: 'pending' }));
    expect(await codeOf(manage.resend('m-1', 'dl-1'))).toBe(
      'WEBHOOK_DELIVERY_NOT_RETRYABLE',
    );
    deliveries.find.mockResolvedValueOnce(null);
    expect(await codeOf(manage.resend('m-1', 'dl-x'))).toBe(
      'RESOURCE_NOT_FOUND',
    );
    deliveries.find.mockResolvedValueOnce(null);
    expect(await codeOf(manage.get('m-1', 'dl-x'))).toBe('RESOURCE_NOT_FOUND');
  });
});

describe('toDeliveryView', () => {
  it('shows the next attempt only while pending', () => {
    expect(toDeliveryView(delivery()).nextAttemptAt).toBeNull();
    expect(toDeliveryView(delivery({ status: 'pending' })).nextAttemptAt).toBe(
      '2026-12-18T10:00:00.000Z',
    );
  });

  it('never exposes the body, URL or lease', () => {
    expect(Object.keys(toDeliveryView(delivery())).sort()).toEqual(
      [
        'attempts',
        'createdAt',
        'deliveredAt',
        'endpointId',
        'eventId',
        'eventType',
        'id',
        'lastAttemptAt',
        'lastError',
        'lastStatusCode',
        'nextAttemptAt',
        'status',
        'updatedAt',
      ].sort(),
    );
  });
});
