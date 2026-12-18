import { Injectable, Logger } from '@nestjs/common';
import { ApiKeyAuthenticator } from '../../../shared/auth/api-key-authenticator.js';
import { apiKeyMatches, parseApiKey } from '../domain/api-key-secret.js';
import { isActive, needsLastUsedUpdate } from '../domain/api-key.js';
import { ApiKeyRepository } from '../domain/ports.js';

/** Verifies a presented API key: format, then hash in constant time, then active. */
@Injectable()
export class AuthenticateApiKey extends ApiKeyAuthenticator {
  private readonly logger = new Logger(AuthenticateApiKey.name);

  constructor(private readonly keys: ApiKeyRepository) {
    super();
  }

  async authenticate(
    value: string,
  ): Promise<{ merchantId: string; apiKeyId: string } | null> {
    // Malformed values never reach the database.
    const parsed = parseApiKey(value);
    if (!parsed) return null;

    const stored = await this.keys.findByPrefix(parsed.prefix);
    // Compares even when nothing was found, so both paths take the same time.
    const matches = apiKeyMatches(parsed.hash, stored?.hash ?? null);
    if (!stored || !matches || !isActive(stored)) return null;

    if (needsLastUsedUpdate(stored, new Date())) {
      // Bookkeeping only: never delays or fails the request.
      this.keys
        .touchLastUsed(stored.id)
        .catch((error: unknown) =>
          this.logger.warn(
            `Could not record last use of API key ${stored.id}: ${(error as Error).message}`,
          ),
        );
    }
    return { merchantId: stored.merchantId, apiKeyId: stored.id };
  }
}
