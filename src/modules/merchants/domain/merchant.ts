export interface Merchant {
  id: string;
  name: string;
  /** Trimmed and lower-cased. */
  email: string;
  createdAt: Date;
}

/** Emails are unique regardless of letter case and surrounding spaces. */
export const normalizeEmail = (email: string): string =>
  email.trim().toLowerCase();
