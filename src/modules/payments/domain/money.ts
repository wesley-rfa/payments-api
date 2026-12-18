/**
 * Money rules (constitution III): amounts are integers in the currency's minor
 * unit (1050 BRL = R$ 10,50), never floating point.
 */
export const CURRENCIES = ['BRL', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Decimal places of each accepted currency (ISO 4217). */
export const MINOR_UNITS: Record<Currency, number> = { BRL: 2, USD: 2, EUR: 2 };

export const MIN_AMOUNT = 1;
/** Technical bound: keeps every amount an exact JavaScript integer. */
export const MAX_AMOUNT = 999_999_999_999;

export const isCurrency = (value: string): value is Currency =>
  (CURRENCIES as readonly string[]).includes(value);

export const isValidAmount = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= MIN_AMOUNT && value <= MAX_AMOUNT;
