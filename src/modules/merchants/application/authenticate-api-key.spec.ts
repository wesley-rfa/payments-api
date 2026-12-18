import { Logger } from '@nestjs/common';
import { generateApiKey } from '../domain/api-key-secret.js';
import type { StoredApiKey } from '../domain/api-key.js';
import type { ApiKeyRepository } from '../domain/ports.js';
import { AuthenticateApiKey } from './authenticate-api-key.js';

function setup(stored: Partial<StoredApiKey> | null, key = generateApiKey()) {
  const record: StoredApiKey | null = stored && {
    id: 'key-1',
    merchantId: 'merchant-1',
    prefix: key.prefix,
    hint: key.hint,
    hash: key.hash,
    createdAt: new Date(),
    lastUsedAt: null,
    revokedAt: null,
    ...stored,
  };
  const findByPrefix = vi.fn(async () => record);
  const touchLastUsed = vi.fn(async () => {});
  const repo = { findByPrefix, touchLastUsed } as unknown as ApiKeyRepository;
  return {
    auth: new AuthenticateApiKey(repo),
    key,
    findByPrefix,
    touchLastUsed,
  };
}

describe('AuthenticateApiKey', () => {
  afterEach(() => vi.restoreAllMocks());

  it('identifies the merchant of an active key and records the use', async () => {
    const { auth, key, findByPrefix, touchLastUsed } = setup({});
    expect(await auth.authenticate(key.value)).toEqual({
      merchantId: 'merchant-1',
      apiKeyId: 'key-1',
    });
    expect(findByPrefix).toHaveBeenCalledWith(key.prefix);
    expect(touchLastUsed).toHaveBeenCalledWith('key-1');
  });

  it('does not record the use again within a minute', async () => {
    const { auth, key, touchLastUsed } = setup({
      lastUsedAt: new Date(Date.now() - 10_000),
    });
    await auth.authenticate(key.value);
    expect(touchLastUsed).not.toHaveBeenCalled();
  });

  it('rejects a malformed value without a lookup', async () => {
    const { auth, findByPrefix } = setup({});
    expect(await auth.authenticate('sk_test_nope')).toBeNull();
    expect(findByPrefix).not.toHaveBeenCalled();
  });

  it('rejects an unknown key', async () => {
    const { auth, key } = setup(null);
    expect(await auth.authenticate(key.value)).toBeNull();
  });

  it('rejects a key with the right prefix but a wrong secret', async () => {
    const real = generateApiKey();
    const forged = `sk_test_${real.prefix}_${'A'.repeat(43)}`;
    const { auth } = setup({}, real);
    expect(await auth.authenticate(forged)).toBeNull();
  });

  it('rejects a revoked key', async () => {
    const { auth, key } = setup({ revokedAt: new Date() });
    expect(await auth.authenticate(key.value)).toBeNull();
  });

  it('does not fail the request when recording the use fails', async () => {
    const warn = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const { auth, key, touchLastUsed } = setup({});
    touchLastUsed.mockRejectedValueOnce(new Error('db down'));
    expect(await auth.authenticate(key.value)).not.toBeNull();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('db down')),
    );
  });
});
