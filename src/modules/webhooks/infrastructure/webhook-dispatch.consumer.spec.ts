import type { AppConfigService } from '../../../config/app-config.service.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../infrastructure/prisma/prisma.service.js';
import type { RabbitMqConnection } from '../../../infrastructure/rabbitmq/rabbitmq.connection.js';
import type { EventEnvelope } from '../../../shared/events/event-envelope.js';
import {
  deliveryBody,
  WebhookDispatchConsumer,
} from './webhook-dispatch.consumer.js';

const event: EventEnvelope = {
  id: '0193e3a0-0000-7000-8000-0000000000e1',
  type: 'payment.captured',
  version: 1,
  occurredAt: '2026-12-18T12:00:00.000Z',
  merchantId: '0193e3a0-0000-7000-8000-0000000000m1',
  sequence: 3,
  data: { amount: 4_000 },
};

class Exposed extends WebhookDispatchConsumer {
  run(tx: Prisma.TransactionClient, correlationId: string | null) {
    return this.handle(event, tx, { correlationId });
  }
}

describe('WebhookDispatchConsumer', () => {
  it('inserts deliveries for the subscribed endpoints in the inbox transaction', async () => {
    const executeRaw = vi.fn().mockResolvedValue(2);
    const consumer = new Exposed(
      {} as PrismaService,
      {} as RabbitMqConnection,
      {} as AppConfigService,
    );
    await consumer.run(
      { $executeRaw: executeRaw } as unknown as Prisma.TransactionClient,
      'req-9',
    );

    const [strings, ...values] = executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = strings.join('?');
    expect(sql).toMatch(/INSERT INTO webhook_deliveries/);
    expect(sql).toMatch(/FOR SHARE/);
    expect(sql).toMatch(/ON CONFLICT \(endpoint_id, event_id\) DO NOTHING/);
    expect(values).toEqual(
      expect.arrayContaining([
        event.id,
        event.type,
        deliveryBody(event),
        'req-9',
        event.merchantId,
        new Date(event.occurredAt),
        '*',
      ]),
    );
  });

  it('stores the event exactly as it came, so every attempt sends the same bytes', () => {
    expect(JSON.parse(deliveryBody(event))).toEqual(event);
    expect(deliveryBody(event)).toBe(deliveryBody({ ...event }));
  });
});
