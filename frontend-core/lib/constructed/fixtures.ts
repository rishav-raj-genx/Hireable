import type { LessonAttempt } from './types';

/** Each call allocates a separate in-memory attempt with deterministic values. */
export function createSeatAttempt(): LessonAttempt {
  const requestA = { actorId: 'A', requestId: 'seat-request-a' } as const;
  const requestB = { actorId: 'B', requestId: 'seat-request-b' } as const;

  return {
    id: 'seat-attempt-1',
    scenario: {
      id: 'last-seat',
      resource: 'seat',
      capacity: 1,
      requests: [requestA, requestB],
    },
    policy: 'stale-write',
    schedule: [
      { request: requestA, operation: 'read' },
      { request: requestB, operation: 'read' },
      { request: requestA, operation: 'write' },
      { request: requestB, operation: 'write' },
    ],
    cursor: 0,
    initialState: {
      remaining: 1,
      cachedReads: { A: null, B: null },
      confirmations: [],
    },
    transitions: [],
    prediction: null,
    priorExplanation: null,
    revisedExplanation: null,
    review: {
      'capacity-rule': null,
      interleaving: null,
      'atomic-condition': null,
      'confirmation-on-success': null,
    },
  };
}
