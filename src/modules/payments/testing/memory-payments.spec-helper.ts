import {
  NOT_YET_PROCESSED,
  type NewPayment,
  type Payment,
} from '../domain/payment.js';
import { createdEvent, type PaymentEvent } from '../domain/payment-event.js';
import { type LockedPayment, PaymentRepository } from '../domain/ports.js';

/** In-memory PaymentRepository for unit tests; serializes `withLocked` per payment. */
export class MemoryPayments extends PaymentRepository {
  rows: Payment[] = [];
  events: PaymentEvent[] = [];
  private seq = 0;
  private locks = new Map<string, Promise<unknown>>();

  private nextId(): string {
    this.seq += 1;
    return `00000000-0000-7000-8000-${String(this.seq).padStart(12, '0')}`;
  }

  create(merchantId: string, idempotencyKey: string, payment: NewPayment) {
    const existing = this.rows.find(
      (p) => p.merchantId === merchantId && p.idempotencyKey === idempotencyKey,
    );
    if (existing) return Promise.resolve({ payment: existing, created: false });
    const created: Payment = {
      ...payment,
      ...NOT_YET_PROCESSED,
      id: this.nextId(),
      merchantId,
      idempotencyKey,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(created);
    this.events.push({
      id: this.nextId(),
      paymentId: created.id,
      sequence: 1,
      ...createdEvent(created.createdAt),
    });
    return Promise.resolve({ payment: created, created: true });
  }

  findById(merchantId: string, id: string) {
    return Promise.resolve(
      this.rows.find((p) => p.id === id && p.merchantId === merchantId) ?? null,
    );
  }

  list(merchantId: string, beforeId: string | null, limit: number) {
    return Promise.resolve(
      this.rows
        .filter((p) => p.merchantId === merchantId)
        .filter((p) => beforeId === null || p.id < beforeId)
        .sort((a, b) => (a.id < b.id ? 1 : -1))
        .slice(0, limit),
    );
  }

  withLocked<T>(
    merchantId: string,
    id: string,
    work: (locked: LockedPayment | null) => Promise<T>,
  ): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => {
        const index = this.rows.findIndex(
          (p) => p.id === id && p.merchantId === merchantId,
        );
        if (index < 0) return work(null);
        // Writes are kept aside and applied only if `work` succeeds (rollback).
        let pending: { payment: Payment; event: PaymentEvent } | null = null;
        const locked: LockedPayment = {
          payment: { ...this.rows[index]! },
          apply: ({ changes, event }) => {
            const payment = {
              ...this.rows[index]!,
              ...changes,
              updatedAt: new Date(),
            };
            pending = {
              payment,
              event: {
                ...event,
                id: this.nextId(),
                paymentId: id,
                sequence:
                  this.events.filter((e) => e.paymentId === id).length + 1,
              },
            };
            return Promise.resolve(payment);
          },
        };
        return work(locked).then((result) => {
          if (pending) {
            this.rows[index] = pending.payment;
            this.events.push(pending.event);
          }
          return result;
        });
      });
    this.locks.set(id, run);
    return run;
  }

  listEvents(
    merchantId: string,
    paymentId: string,
    afterId: string | null,
    limit: number,
  ) {
    if (
      !this.rows.some((p) => p.id === paymentId && p.merchantId === merchantId)
    ) {
      return Promise.resolve(null);
    }
    return Promise.resolve(
      this.events
        .filter((e) => e.paymentId === paymentId)
        .filter((e) => afterId === null || e.id > afterId)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit),
    );
  }
}
