/** Who is calling, set on the request by AuthGuard. */
export type Principal =
  | { kind: 'merchant'; merchantId: string; apiKeyId: string }
  | { kind: 'operator' };

export type MerchantPrincipal = Extract<Principal, { kind: 'merchant' }>;

export interface RequestWithPrincipal {
  principal?: Principal;
}
