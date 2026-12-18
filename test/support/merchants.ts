import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { TEST_OPERATOR_KEY } from './create-test-app.js';

export interface OnboardedMerchant {
  merchant: { id: string; name: string; email: string; createdAt: string };
  /** The full secret API key, as returned once at onboarding. */
  key: string;
  apiKeyId: string;
}

/** Unique email, so tests never collide in the shared database. */
export const uniqueEmail = (label = 'merchant'): string =>
  `${label}-${randomUUID()}@example.test`;

/** Onboards a merchant through the admin endpoint and returns its first key. */
export async function onboardMerchant(
  http: Server,
  overrides: { name?: string; email?: string } = {},
): Promise<OnboardedMerchant> {
  const res = await request(http)
    .post('/v1/admin/merchants')
    .set('authorization', `Bearer ${TEST_OPERATOR_KEY}`)
    .send({ name: 'Test Merchant', email: uniqueEmail(), ...overrides });
  if (res.status !== 201) {
    throw new Error(
      `onboarding failed: ${res.status} ${JSON.stringify(res.body)}`,
    );
  }
  const body = res.body as {
    merchant: OnboardedMerchant['merchant'];
    apiKey: { id: string; key: string };
  };
  return {
    merchant: body.merchant,
    key: body.apiKey.key,
    apiKeyId: body.apiKey.id,
  };
}

/** Authorization header value for a key. */
export const bearer = (key: string): string => `Bearer ${key}`;
