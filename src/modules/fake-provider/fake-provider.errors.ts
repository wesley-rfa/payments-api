/** The simulated provider is down for this call; it recorded nothing. */
export class FakeProviderUnavailableError extends Error {
  constructor() {
    super('Fake provider unavailable');
    this.name = 'FakeProviderUnavailableError';
  }
}

/** The simulated provider refuses the operation; it recorded nothing. */
export class FakeProviderRejectedError extends Error {
  constructor(readonly reason: string) {
    super(`Fake provider rejected the operation: ${reason}`);
    this.name = 'FakeProviderRejectedError';
  }
}
