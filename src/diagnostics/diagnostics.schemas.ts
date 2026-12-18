import { z } from 'zod';

/** Body of `POST /v1/diagnostics/validation`: exercises field validation errors. */
export const validationProbeSchema = z.strictObject({
  name: z.string().min(2).max(100),
  amount: z.number().int().min(1),
});
export type ValidationProbe = z.infer<typeof validationProbeSchema>;

/** Query of `GET /v1/diagnostics/slow`. */
export const slowQuerySchema = z.object({
  ms: z.coerce.number().int().min(0).max(5_000).default(1_000),
  touchDependencies: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
});
export type SlowQuery = z.infer<typeof slowQuerySchema>;
