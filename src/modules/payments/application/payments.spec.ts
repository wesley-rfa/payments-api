import { decodeCursor } from '../../../shared/pagination/cursor.js';
import {
  NOT_YET_PROCESSED,
  type NewPayment,
  type Payment,
} from '../domain/payment.js';
import { PaymentRepository } from '../domain/ports.js';
import { CreatePayment } from './create-payment.js';
import { GetPayment } from './get-payment.js';
import { ListPayments } from './list-payments.js';

class MemoryPayments extends PaymentRepository {
  rows: Payment[] = [];
  private seq = 0;

  create(merchantId: string, idempotencyKey: string, payment: NewPayment) {
    const existing = this.rows.find(
      (p) => p.merchantId === merchantId && p.idempotencyKey === idempotencyKey,
    );
    if (existing) return Promise.resolve({ payment: existing, created: false });
    this.seq += 1;
    const created: Payment = {
      ...payment,
      ...NOT_YET_PROCESSED,
      id: `00000000-0000-7000-8000-${String(this.seq).padStart(12, '0')}`,
      merchantId,
      idempotencyKey,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.rows.push(created);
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
}

describe('payments use cases', () => {
  let repo: MemoryPayments;
  beforeEach(() => {
    repo = new MemoryPayments();
  });

  describe('CreatePayment', () => {
    it('creates a pending payment', async () => {
      const payment = await new CreatePayment(repo).execute('m1', 'k', {
        amount: 1050,
        currency: 'BRL',
      });
      expect(payment).toMatchObject({
        status: 'pending',
        amount: 1050,
        description: null,
        metadata: {},
      });
    });

    it('returns the payment a key already created for the same request', async () => {
      const create = new CreatePayment(repo);
      const first = await create.execute('m1', 'k', {
        amount: 1050,
        currency: 'BRL',
        metadata: {},
      });
      const again = await create.execute('m1', 'k', {
        amount: 1050,
        currency: 'BRL',
      });
      expect(again).toBe(first);
      expect(repo.rows).toHaveLength(1);
    });

    it('rejects a key that already created a different payment', async () => {
      const create = new CreatePayment(repo);
      await create.execute('m1', 'k', { amount: 1050, currency: 'BRL' });
      await expect(
        create.execute('m1', 'k', { amount: 2000, currency: 'BRL' }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
      expect(repo.rows).toHaveLength(1);
    });
  });

  describe('GetPayment', () => {
    it("answers not found for a missing or another merchant's payment", async () => {
      const { id } = await new CreatePayment(repo).execute('m1', 'k', {
        amount: 1,
        currency: 'USD',
      });
      const get = new GetPayment(repo);
      await expect(get.execute('m1', id)).resolves.toMatchObject({ id });
      await expect(get.execute('m2', id)).rejects.toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
      });
    });
  });

  describe('ListPayments', () => {
    it('pages newest first with a cursor to the next page', async () => {
      const create = new CreatePayment(repo);
      for (const key of ['a', 'b', 'c']) {
        await create.execute('m1', key, { amount: 1, currency: 'EUR' });
      }
      const list = new ListPayments(repo);
      const first = await list.execute('m1', null, 2);
      expect(first.data.map((p) => p.idempotencyKey)).toEqual(['c', 'b']);
      const next = decodeCursor(first.nextCursor!);
      const second = await list.execute('m1', next, 2);
      expect(second.data.map((p) => p.idempotencyKey)).toEqual(['a']);
      expect(second.nextCursor).toBeNull();
    });
  });
});
