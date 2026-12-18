import { withoutWebhookSecret } from './views.js';

describe('withoutWebhookSecret', () => {
  it('withholds the secret from the stored copy of a response', () => {
    const stored = withoutWebhookSecret({ id: 'ep-1', secret: 'whsec_abc' });
    expect(stored).toEqual({ id: 'ep-1', secret: null });
    expect(JSON.stringify(stored)).not.toContain('whsec_');
  });

  it('leaves other bodies alone', () => {
    expect(withoutWebhookSecret({ id: 'ep-1' })).toEqual({ id: 'ep-1' });
    expect(withoutWebhookSecret(undefined)).toBeUndefined();
  });
});
