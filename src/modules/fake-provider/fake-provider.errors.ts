/** The simulated provider is down for this call; it recorded nothing. */
export class FakeProviderUnavailableError extends Error {
  constructor() {
    super('Fake provider unavailable');
    this.name = 'FakeProviderUnavailableError';
  }
}

/**
 * The simulated provider refuses the operation; it recorded nothing.
 * `settled` says the payment was already finished at the provider, for
 * example captured by a call whose answer the client never received.
 */
export class FakeProviderRejectedError extends Error {
  constructor(
    readonly reason: string,
    readonly settled?: 'captured' | 'voided',
  ) {
    super(`Fake provider rejected the operation: ${reason}`);
    this.name = 'FakeProviderRejectedError';
  }
}
