import { z } from 'zod';
import { checkUrl } from '../domain/url-policy.js';
import {
  ALL_EVENTS,
  MAX_URL_LENGTH,
  WEBHOOK_EVENT_TYPES,
} from '../domain/webhook-endpoint.js';

export const webhookIdSchema = z.uuid();

/**
 * Shape only: an absolute URL without credentials or a fragment. Whether its
 * scheme and address are allowed is the use case's job (WEBHOOK_URL_NOT_ALLOWED).
 */
const urlSchema = z
  .string()
  .max(MAX_URL_LENGTH)
  .refine((value) => {
    const result = checkUrl(value, {
      allowHttp: true,
      allowedPrivateHosts: [],
    });
    return result.ok || result.reason !== 'invalid';
  });

/** `["*"]` alone, or 1–9 distinct event types (the SQL function `webhook_event_types_valid` agrees). */
const eventTypesSchema = z
  .array(z.enum([ALL_EVENTS, ...WEBHOOK_EVENT_TYPES]))
  .min(1)
  .max(WEBHOOK_EVENT_TYPES.length)
  .refine((types) => new Set(types).size === types.length)
  .refine((types) => !types.includes(ALL_EVENTS) || types.length === 1);

export const createEndpointSchema = z.strictObject({
  url: urlSchema,
  eventTypes: eventTypesSchema.optional(),
});
export type CreateEndpointBody = z.infer<typeof createEndpointSchema>;

export const updateEndpointSchema = z
  .strictObject({
    url: urlSchema.optional(),
    eventTypes: eventTypesSchema.optional(),
    status: z.enum(['enabled', 'disabled']).optional(),
  })
  .refine((body) => Object.keys(body).length > 0);
export type UpdateEndpointBody = z.infer<typeof updateEndpointSchema>;
