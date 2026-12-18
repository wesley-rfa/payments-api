import { AppException } from '../../../shared/errors/app.exception.js';
import type { MerchantRepository } from '../domain/ports.js';
import { GetMerchantProfile } from './get-merchant-profile.js';

describe('GetMerchantProfile', () => {
  const merchant = {
    id: 'm-1',
    name: 'Acme',
    email: 'ops@acme.test',
    createdAt: new Date(),
  };

  it('returns the merchant', async () => {
    const repo = {
      findById: async () => merchant,
    } as unknown as MerchantRepository;
    expect(await new GetMerchantProfile(repo).execute('m-1')).toBe(merchant);
  });

  it('reports a vanished merchant as not found', async () => {
    const repo = {
      findById: async () => null,
    } as unknown as MerchantRepository;
    await expect(new GetMerchantProfile(repo).execute('m-1')).rejects.toEqual(
      new AppException('RESOURCE_NOT_FOUND'),
    );
  });
});
