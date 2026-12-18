import type { AppConfigService } from '../../../config/app-config.service.js';
import {
  generateWebhookSecret,
  SecretBox,
  SecretDecryptionError,
} from './secret-box.js';

const boxWith = (fill: number) =>
  new SecretBox({
    get: () => Buffer.alloc(32, fill).toString('base64'),
  } as unknown as AppConfigService);

describe('SecretBox', () => {
  const box = boxWith(1);
  const endpointId = '0193e3a0-0000-7000-8000-000000000001';

  it('round-trips a secret and never stores it in plain text', () => {
    const secret = generateWebhookSecret();
    const stored = box.encrypt(secret, endpointId);
    expect(stored).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(stored).not.toContain(secret.slice(6));
    expect(box.decrypt(stored, endpointId)).toBe(secret);
  });

  it('uses a fresh IV each time', () => {
    expect(box.encrypt('whsec_x', endpointId)).not.toBe(
      box.encrypt('whsec_x', endpointId),
    );
  });

  it('refuses another key, another endpoint, a tampered value and a bad format', () => {
    const stored = box.encrypt('whsec_x', endpointId);
    expect(() => boxWith(2).decrypt(stored, endpointId)).toThrow(
      SecretDecryptionError,
    );
    expect(() =>
      box.decrypt(stored, '0193e3a0-0000-7000-8000-000000000002'),
    ).toThrow(SecretDecryptionError);
    const [format, iv, tag, ciphertext] = stored.split('.');
    const flipped = `${ciphertext!.startsWith('A') ? 'B' : 'A'}${ciphertext!.slice(1)}`;
    expect(() =>
      box.decrypt([format, iv, tag, flipped].join('.'), endpointId),
    ).toThrow(SecretDecryptionError);
    const truncatedTag = [format, iv, tag!.slice(0, 8), ciphertext].join('.');
    expect(() => box.decrypt(truncatedTag, endpointId)).toThrow(
      SecretDecryptionError,
    );
    expect(() => box.decrypt('', endpointId)).toThrow(SecretDecryptionError);
    expect(() => box.decrypt('v2.a.b.c', endpointId)).toThrow(
      SecretDecryptionError,
    );
  });

  it('generates whsec_ secrets with 32 random bytes', () => {
    const secret = generateWebhookSecret();
    expect(secret).toMatch(/^whsec_[\w-]{43}$/);
    expect(generateWebhookSecret()).not.toBe(secret);
  });
});
