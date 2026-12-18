import type { PaymentStatus } from './payment.js';
import type { NewPaymentEvent } from './payment-event.js';
import { createdEvent } from './payment-event.js';
import {
  type PaymentAction,
  InvalidTransitionError,
  canTransition,
  replayRefundedAmount,
  replayStatus,
  transition,
  type TransitionOutcome,
} from './payment-state-machine.js';

const NOW = new Date('2026-12-18T12:00:00.000Z');
const STATUSES: PaymentStatus[] = [
  'pending',
  'authorized',
  'captured',
  'failed',
  'canceled',
  'refunded',
];
const ACTIONS: PaymentAction[] = ['confirm', 'capture', 'cancel', 'refund'];
const ALLOWED = new Set([
  'pending:confirm',
  'pending:cancel',
  'authorized:capture',
  'authorized:cancel',
  'captured:refund',
]);
/** A payment of 1000 with nothing refunded yet. */
const at = (status: PaymentStatus, refundedAmount = 0) => ({
  status,
  amount: 1_000,
  refundedAmount,
});

const outcomeFor = (action: PaymentAction): TransitionOutcome =>
  action === 'confirm'
    ? {
        action,
        result: 'authorized',
        providerReference: 'ref-1',
        paymentMethod: 'pm_test_success',
      }
    : action === 'refund'
      ? { action, refundId: 'refund-1', amount: 400 }
      : { action };

describe('payment state machine', () => {
  const matrix = STATUSES.flatMap((status) =>
    ACTIONS.map((action) => [status, action] as const),
  );

  it.each(matrix)('%s + %s follows the table (SC-003)', (status, action) => {
    const allowed = ALLOWED.has(`${status}:${action}`);
    expect(canTransition(status, action)).toBe(allowed);
    if (allowed) {
      expect(() =>
        transition(at(status), outcomeFor(action), NOW),
      ).not.toThrow();
    } else {
      const error = (() => {
        try {
          transition(at(status), outcomeFor(action), NOW);
        } catch (thrown) {
          return thrown;
        }
        throw new Error('expected a rejection');
      })();
      expect(error).toBeInstanceOf(InvalidTransitionError);
      expect(error).toMatchObject({ currentStatus: status, action });
    }
  });

  it('authorizes with the provider reference and payment method', () => {
    expect(transition(at('pending'), outcomeFor('confirm'), NOW)).toEqual({
      changes: {
        status: 'authorized',
        paymentMethod: 'pm_test_success',
        providerReference: 'ref-1',
        authorizedAt: NOW,
      },
      event: {
        type: 'authorized',
        fromStatus: 'pending',
        toStatus: 'authorized',
        failureCode: null,
        refundId: null,
        amount: null,
        occurredAt: NOW,
      },
    });
  });

  it('fails a declined confirmation with its failure code', () => {
    expect(
      transition(
        at('pending'),
        {
          action: 'confirm',
          result: 'declined',
          failureCode: 'insufficient_funds',
          paymentMethod: 'pm_test_insufficient_funds',
        },
        NOW,
      ),
    ).toEqual({
      changes: {
        status: 'failed',
        paymentMethod: 'pm_test_insufficient_funds',
        failureCode: 'insufficient_funds',
        failedAt: NOW,
      },
      event: {
        type: 'failed',
        fromStatus: 'pending',
        toStatus: 'failed',
        failureCode: 'insufficient_funds',
        refundId: null,
        amount: null,
        occurredAt: NOW,
      },
    });
  });

  it.each<[PaymentStatus, PaymentAction, PaymentStatus, string]>([
    ['authorized', 'capture', 'captured', 'capturedAt'],
    ['authorized', 'cancel', 'canceled', 'canceledAt'],
    ['pending', 'cancel', 'canceled', 'canceledAt'],
  ])('%s + %s sets only status and %s', (from, action, to, field) => {
    const { changes, event } = transition(
      at(from),
      { action } as TransitionOutcome,
      NOW,
    );
    expect(changes).toEqual({ status: to, [field]: NOW });
    expect(event).toMatchObject({ type: to, fromStatus: from, toStatus: to });
  });

  describe('refund (feature 006)', () => {
    const refund = (amount: number, refundedAmount = 0) =>
      transition(
        at('captured', refundedAmount),
        { action: 'refund', refundId: 'r-1', amount },
        NOW,
      );

    it('keeps a partially refunded payment captured, with a refunded entry', () => {
      expect(refund(400)).toEqual({
        changes: { refundedAmount: 400 },
        event: {
          type: 'refunded',
          fromStatus: 'captured',
          toStatus: 'captured',
          failureCode: null,
          refundId: 'r-1',
          amount: 400,
          occurredAt: NOW,
        },
      });
    });

    it('moves the payment to refunded when nothing is left', () => {
      expect(refund(600, 400)).toEqual({
        changes: { refundedAmount: 1_000, status: 'refunded', refundedAt: NOW },
        event: expect.objectContaining({
          type: 'refunded',
          fromStatus: 'captured',
          toStatus: 'refunded',
          amount: 600,
        }),
      });
    });

    it.each([
      [601, 400],
      [0, 0],
      [-5, 0],
    ])('refuses %i with %i already refunded', (amount, refunded) => {
      expect(() => refund(amount, refunded)).toThrow(RangeError);
    });

    it('refuses a refunded payment like any other invalid transition', () => {
      expect(() =>
        transition(
          at('refunded', 1_000),
          { action: 'refund', refundId: 'r', amount: 1 },
          NOW,
        ),
      ).toThrow(InvalidTransitionError);
    });
  });
});

describe('replayStatus (SC-004)', () => {
  const paths: PaymentAction[][] = [
    [],
    ['confirm'],
    ['cancel'],
    ['confirm', 'capture'],
    ['confirm', 'cancel'],
    ['confirm', 'capture', 'refund'],
    ['confirm', 'capture', 'refund', 'refund'],
  ];

  it.each(paths)(
    'folding the events of %j reproduces the final status',
    (...path) => {
      let state = at('pending');
      const events: NewPaymentEvent[] = [createdEvent(NOW)];
      for (const action of path) {
        const amount = action === 'refund' ? 500 : 0;
        const { changes, event } = transition(
          state,
          action === 'refund'
            ? { action, refundId: `r-${events.length}`, amount }
            : outcomeFor(action),
          NOW,
        );
        state = { ...state, ...changes };
        events.push(event);
      }
      expect(replayStatus(events)).toBe(state.status);
      expect(replayRefundedAmount(events)).toBe(state.refundedAmount);
    },
  );

  it('rejects a history that does not start with created', () => {
    expect(() =>
      replayStatus([
        { type: 'authorized', fromStatus: 'pending', toStatus: 'authorized' },
      ]),
    ).toThrow(/start with a created/);
  });

  it('rejects a broken chain', () => {
    expect(() =>
      replayStatus([
        createdEvent(NOW),
        { type: 'captured', fromStatus: 'authorized', toStatus: 'captured' },
      ]),
    ).toThrow(/History breaks/);
  });
});
