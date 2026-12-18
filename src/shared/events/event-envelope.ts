/**
 * The envelope every domain event is published in (feature 004, research R3,
 * contracts/payment-event.schema.json). The outbox stores the common fields as
 * columns and the type-specific part as `payload`; the relay joins them here.
 */
export interface EventEnvelope {
  id: string;
  type: string;
  version: number;
  occurredAt: string;
  merchantId: string;
  sequence: number;
  [field: string]: unknown;
}

/** What an outbox row carries, whatever its aggregate. */
export interface OutboxRecordFields {
  id: string;
  type: string;
  schemaVersion: number;
  merchantId: string;
  sequence: number;
  occurredAt: Date;
  payload: Record<string, unknown>;
}

export function toEnvelope(record: OutboxRecordFields): EventEnvelope {
  return {
    id: record.id,
    type: record.type,
    version: record.schemaVersion,
    occurredAt: record.occurredAt.toISOString(),
    merchantId: record.merchantId,
    sequence: record.sequence,
    ...record.payload,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads a received message body as an envelope. Checks only the common fields
 * every consumer relies on; unknown fields are kept and ignored (research R3).
 */
export function parseEnvelope(body: Buffer | string): EventEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(body.toString());
  } catch {
    throw new InvalidEnvelopeError('body is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new InvalidEnvelopeError('body is not an object');
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || !UUID.test(v.id))
    throw new InvalidEnvelopeError('id must be a UUID');
  if (typeof v.type !== 'string' || v.type === '')
    throw new InvalidEnvelopeError('type is required');
  if (!Number.isInteger(v.version) || (v.version as number) < 1)
    throw new InvalidEnvelopeError('version must be a positive integer');
  if (typeof v.merchantId !== 'string' || !UUID.test(v.merchantId))
    throw new InvalidEnvelopeError('merchantId must be a UUID');
  if (!Number.isInteger(v.sequence) || (v.sequence as number) < 1)
    throw new InvalidEnvelopeError('sequence must be a positive integer');
  if (
    typeof v.occurredAt !== 'string' ||
    Number.isNaN(Date.parse(v.occurredAt))
  )
    throw new InvalidEnvelopeError('occurredAt must be a date-time');
  return v as EventEnvelope;
}

/** A message that is not a valid envelope; retrying cannot fix it. */
export class InvalidEnvelopeError extends Error {
  constructor(reason: string) {
    super(`Invalid event envelope: ${reason}`);
    this.name = 'InvalidEnvelopeError';
  }
}
