import { z } from 'zod';

/** The HTTP header that carries the idempotency key (lower case, as Node exposes it). */
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

/** 1–255 printable ASCII characters (space to tilde). */
export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x20-\x7E]+$/);
