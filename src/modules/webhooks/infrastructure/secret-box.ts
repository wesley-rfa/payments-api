import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { AppConfigService } from '../../../config/app-config.service.js';

const FORMAT = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A new signing secret: `whsec_` + 32 random bytes in base64url (research R1). */
export const generateWebhookSecret = (): string =>
  `whsec_${randomBytes(32).toString('base64url')}`;

export class SecretDecryptionError extends Error {
  constructor() {
    super('Webhook secret could not be decrypted');
    this.name = 'SecretDecryptionError';
  }
}

/**
 * Encrypts webhook signing secrets with AES-256-GCM under WEBHOOK_SECRET_KEY.
 * The endpoint id is authenticated data, so a ciphertext copied to another
 * endpoint's row does not decrypt. Format: `v1.<iv>.<tag>.<ciphertext>`.
 */
@Injectable()
export class SecretBox {
  private readonly key: Buffer;

  constructor(config: AppConfigService) {
    this.key = Buffer.from(config.get('WEBHOOK_SECRET_KEY'), 'base64');
  }

  encrypt(secret: string, endpointId: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    cipher.setAAD(Buffer.from(endpointId));
    const ciphertext = Buffer.concat([
      cipher.update(secret, 'utf8'),
      cipher.final(),
    ]);
    return [FORMAT, iv, cipher.getAuthTag(), ciphertext]
      .map((part) =>
        typeof part === 'string' ? part : part.toString('base64url'),
      )
      .join('.');
  }

  decrypt(stored: string, endpointId: string): string {
    const parts = stored.split('.');
    if (parts.length !== 4 || parts[0] !== FORMAT)
      throw new SecretDecryptionError();
    const [iv, tag, ciphertext] = parts
      .slice(1)
      .map((part) => Buffer.from(part, 'base64url'));
    try {
      if (iv!.length !== IV_BYTES || tag!.length !== TAG_BYTES)
        throw new SecretDecryptionError();
      const decipher = createDecipheriv(ALGORITHM, this.key, iv!, {
        authTagLength: TAG_BYTES,
      });
      decipher.setAAD(Buffer.from(endpointId));
      decipher.setAuthTag(tag!);
      return Buffer.concat([
        decipher.update(ciphertext!),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new SecretDecryptionError();
    }
  }
}
