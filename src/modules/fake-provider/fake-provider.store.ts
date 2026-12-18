export type Operation = 'authorize' | 'capture' | 'void' | 'refund';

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
  /**
   * Runs `work` alone for this payment: the checks across operations ("was
   * it voided?") and the insert happen as one step, even for a call the
   * client already abandoned.
   */
  abstract exclusive<T>(
    paymentReference: string,
    work: (store: FakeProviderStore) => Promise<T>,
  ): Promise<T>;

  abstract findByKey(idempotencyKey: string): Promise<OperationRecord | null>;
  abstract findForPayment(
    paymentReference: string,
    operation: Operation,
  ): Promise<OperationRecord | null>;
  /** Sum of the payment's succeeded refunds (feature 006). */
  abstract refundedTotal(paymentReference: string): Promise<number>;
  /**
   * Records the operation unless its key is already recorded, and returns the
   * stored row with `inserted` saying which one happened.
   */
  abstract record(
    operation: NewOperation,
  ): Promise<{ record: OperationRecord; inserted: boolean }>;
}
