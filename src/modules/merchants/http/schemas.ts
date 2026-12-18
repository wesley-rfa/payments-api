import { z } from 'zod';

/** Body of `POST /v1/admin/merchants`. */
export const onboardMerchantSchema = z.strictObject({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().pipe(z.email().max(254)),
});
export type OnboardMerchantBody = z.infer<typeof onboardMerchantSchema>;

/** Path parameter naming an API key. */
export const apiKeyIdSchema = z.uuid();
