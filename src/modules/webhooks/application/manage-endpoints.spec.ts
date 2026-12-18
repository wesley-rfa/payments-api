import type { AppConfigService } from '../../../config/app-config.service.js';
import { AppException } from '../../../shared/errors/app.exception.js';
import type { WebhookEndpointRepository } from '../domain/ports.js';
import type { WebhookEndpoint } from '../domain/webhook-endpoint.js';
import type { SecretBox } from '../infrastructure/secret-box.js';
import { ManageWebhookEndpoints } from './manage-endpoints.js';

const endpoint = (fields: Partial<WebhookEndpoint> = {}): WebhookEndpoint => ({
  id: 'ep-1',
  merchantId: 'm-1',
  url: 'https://shop.example/hooks',
  eventTypes: ['*'],
  status: 'enabled',
  createdAt: new Date(),
  updatedAt: new Date(),
  ...fields,
});

function setup(settings: Record<string, unknown> = {}) {
  const repo = {
    create: vi.fn(
      (
        _m: string,
        input: { url: string; eventTypes: string[] },
        _l: number,
        encrypt: (id: string) => string,
      ) => {
        encrypt('ep-1');
        return Promise.resolve(endpoint(input));
      },
    ),
    list: vi.fn().mockResolvedValue([]),
    find: vi.fn().mockResolvedValue(endpoint()),
    update: vi.fn().mockResolvedValue(endpoint()),
    rotateSecret: vi.fn(
      (_m: string, id: string, encrypt: (id: string) => string) => {
        encrypt(id);
        return Promise.resolve(endpoint());
      },
    ),
    delete: vi.fn().mockResolvedValue(true),
  };
  const secrets = {
    encrypt: vi.fn((secret: string, id: string) => `v1.enc(${secret},${id})`),
  };
  const values: Record<string, unknown> = {
    WEBHOOK_ALLOW_HTTP: false,
    WEBHOOK_ALLOWED_PRIVATE_HOSTS: [],
    ...settings,
  };
  const manage = new ManageWebhookEndpoints(
    repo as unknown as WebhookEndpointRepository,
    secrets as unknown as SecretBox,
    { get: (key: string) => values[key] } as unknown as AppConfigService,
  );
  return { manage, repo, secrets };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof AppException ? error.code : error;
  }
  return 'resolved';
};

describe('ManageWebhookEndpoints', () => {
  it('creates an endpoint subscribed to everything by default, with a secret encrypted for its id', async () => {
    const { manage, repo, secrets } = setup();
    const { endpoint: created, secret } = await manage.create('m-1', {
      url: 'https://shop.example/hooks',
    });
    expect(secret).toMatch(/^whsec_/);
    expect(created.eventTypes).toEqual(['*']);
    expect(repo.create).toHaveBeenCalledWith(
      'm-1',
      { url: 'https://shop.example/hooks', eventTypes: ['*'] },
      10,
      expect.any(Function),
    );
    expect(secrets.encrypt).toHaveBeenCalledWith(secret, 'ep-1');
  });

  it('refuses URLs the policy does not allow, before touching the repository', async () => {
    const { manage, repo } = setup();
    for (const url of [
      'http://shop.example/hooks',
      'https://127.0.0.1/hooks',
      'https://localhost/x',
    ]) {
      expect(await codeOf(manage.create('m-1', { url }))).toBe(
        'WEBHOOK_URL_NOT_ALLOWED',
      );
      expect(await codeOf(manage.update('m-1', 'ep-1', { url }))).toBe(
        'WEBHOOK_URL_NOT_ALLOWED',
      );
    }
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.update).not.toHaveBeenCalled();
  });

  it('allows HTTP and named private hosts when configured', async () => {
    const { manage } = setup({
      WEBHOOK_ALLOW_HTTP: true,
      WEBHOOK_ALLOWED_PRIVATE_HOSTS: ['127.0.0.1'],
    });
    expect(
      await codeOf(
        manage.create('m-1', { url: 'http://127.0.0.1:4000/hooks' }),
      ),
    ).toBe('resolved');
  });

  it('answers the limit when the repository refuses a new endpoint', async () => {
    const { manage, repo } = setup();
    repo.create.mockResolvedValueOnce(null as never);
    expect(
      await codeOf(manage.create('m-1', { url: 'https://shop.example/hooks' })),
    ).toBe('WEBHOOK_ENDPOINT_LIMIT');
  });

  it('answers not found for an unknown or foreign endpoint', async () => {
    const { manage, repo } = setup();
    repo.find.mockResolvedValueOnce(null);
    repo.update.mockResolvedValueOnce(null);
    repo.rotateSecret.mockResolvedValueOnce(null as never);
    repo.delete.mockResolvedValueOnce(false);
    expect(await codeOf(manage.get('m-1', 'x'))).toBe('RESOURCE_NOT_FOUND');
    expect(
      await codeOf(manage.update('m-1', 'x', { status: 'disabled' })),
    ).toBe('RESOURCE_NOT_FOUND');
    expect(await codeOf(manage.rotateSecret('m-1', 'x'))).toBe(
      'RESOURCE_NOT_FOUND',
    );
    expect(await codeOf(manage.delete('m-1', 'x'))).toBe('RESOURCE_NOT_FOUND');
  });

  it('rotates to a new secret encrypted for the same endpoint', async () => {
    const { manage, secrets } = setup();
    const first = await manage.rotateSecret('m-1', 'ep-1');
    const second = await manage.rotateSecret('m-1', 'ep-1');
    expect(first.secret).not.toBe(second.secret);
    expect(secrets.encrypt).toHaveBeenLastCalledWith(second.secret, 'ep-1');
  });
});
