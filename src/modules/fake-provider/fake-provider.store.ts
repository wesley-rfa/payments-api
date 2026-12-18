export type Operation = 'authorize' | 'capture' | 'void';

export interface OperationRecord {
  id: string;
  idempotencyKey: string;
  operation: Operation;
  paymentReference: string;
  amount: number;
  currency: string;
  paymentMethod: string | null;
  outcome: 'succeeded' | 'declined';
  declineCode: string | null;
}

export type NewOperation = Omit<OperationRecord, 'id'>;

/** The fake provider's memory (table fake_provider_operations). */
export abstract class FakeProviderStore {
  abstract findByKey(idempotencyKey: string): Promise<OperationRecord | null>;
  abstract findForPayment(
    paymentReference: string,
    operation: Operation,
  ): Promise<OperationRecord | null>;
  /**
   * Records the operation unless its key is already recorded, and returns the
   * stored row with `inserted` saying which one happened.
   */
  abstract record(
    operation: NewOperation,
  ): Promise<{ record: OperationRecord; inserted: boolean }>;
}
