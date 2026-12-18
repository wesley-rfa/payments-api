import { hashApiKey, parseApiKey } from '../domain/api-key-secret.js';
import type { NewApiKey } from '../domain/api-key.js';
import type { MerchantRepository } from '../domain/ports.js';
import { OnboardMerchant } from './onboard-merchant.js';

describe('OnboardMerchant', () => {
  it('normalizes the input and stores only the hash of the new key', async () => {
    let storedKey: NewApiKey | undefined;
    const createWithKey = vi.fn(
      async (merchant: { name: string; email: string }, key: NewApiKey) => {
        storedKey = key;
        return {
          merchant: { id: 'm-1', createdAt: new Date(), ...merchant },
          apiKey: {
            id: 'k-1',
            merchantId: 'm-1',
            prefix: key.prefix,
            hint: key.hint,
            createdAt: new Date(),
            lastUsedAt: null,
            revokedAt: null,
          },
        };
      },
    );
    const onboard = new OnboardMerchant({
      createWithKey,
    } as unknown as MerchantRepository);

    const result = await onboard.execute({
      name: '  Acme  ',
      email: ' Ops@Acme.TEST ',
    });

    expect(createWithKey).toHaveBeenCalledWith(
      { name: 'Acme', email: 'ops@acme.test' },
      expect.anything(),
    );
    expect(parseApiKey(result.keyValue)?.prefix).toBe(storedKey!.prefix);
    expect(storedKey!.hash.equals(hashApiKey(result.keyValue))).toBe(true);
    expect(Object.values(storedKey!)).not.toContain(result.keyValue);
    expect(result.merchant.email).toBe('ops@acme.test');
  });
});
