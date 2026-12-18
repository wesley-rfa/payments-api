/**
 * Port: turns a presented API key into the merchant it belongs to, or null.
 * Implemented by the merchants module, so shared code never imports it.
 */
export abstract class ApiKeyAuthenticator {
  abstract authenticate(
    value: string,
  ): Promise<{ merchantId: string; apiKeyId: string } | null>;
}
