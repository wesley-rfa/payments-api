import type { PaymentStatus } from './payment.js';
import type { NewPaymentEvent } from './payment-event.js';
import { createdEvent } from './payment-event.js';
import {
  type PaymentAction,
  InvalidTransitionError,
  canTransition,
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
];
const ACTIONS: PaymentAction[] = ['confirm', 'capture', 'cancel'];
const ALLOWED = new Set([
  'pending:confirm',
  'pending:cancel',
  'authorized:capture',
  'authorized:cancel',
]);

const outcomeFor = (action: PaymentAction): TransitionOutcome =>
  action === 'confirm'
    ? {
        action,
        result: 'authorized',
        providerReference: 'ref-1',
        paymentMethod: 'pm_test_success',
      }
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
        transition({ status }, outcomeFor(action), NOW),
      ).not.toThrow();
    } else {
      const error = (() => {
        try {
          transition({ status }, outcomeFor(action), NOW);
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
    expect(
      transition({ status: 'pending' }, outcomeFor('confirm'), NOW),
    ).toEqual({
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
        occurredAt: NOW,
      },
    });
  });

  it('fails a declined confirmation with its failure code', () => {
    expect(
      transition(
        { status: 'pending' },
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
      { status: from },
      { action } as TransitionOutcome,
      NOW,
    );
    expect(changes).toEqual({ status: to, [field]: NOW });
    expect(event).toMatchObject({ type: to, fromStatus: from, toStatus: to });
  });
});

describe('replayStatus (SC-004)', () => {
  const paths: PaymentAction[][] = [
    [],
    ['confirm'],
    ['cancel'],
    ['confirm', 'capture'],
    ['confirm', 'cancel'],
  ];

  it.each(paths)(
    'folding the events of %j reproduces the final status',
    (...path) => {
      let status: PaymentStatus = 'pending';
      const events: NewPaymentEvent[] = [createdEvent(NOW)];
      for (const action of path) {
        const { changes, event } = transition(
          { status },
          outcomeFor(action),
          NOW,
        );
        status = changes.status!;
        events.push(event);
      }
      expect(replayStatus(events)).toBe(status);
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
