import { describe, expect, it } from 'vitest';
import { createSeatAttempt } from '../lib/constructed/fixtures';

describe('constructed lesson contract', () => {
  it('initialises an independent last-seat attempt without an interview', () => {
    const attempt = createSeatAttempt();

    expect(attempt.scenario.resource).toBe('seat');
    expect(attempt.scenario.capacity).toBe(1);
    expect(attempt.initialState).toEqual({
      remaining: 1,
      cachedReads: { A: null, B: null },
      confirmations: [],
    });
    expect(attempt.priorExplanation).toBeNull();
    expect(attempt.prediction).toBeNull();
    expect(attempt.transitions).toEqual([]);
    expect(attempt.cursor).toBe(0);
    expect(Object.values(attempt.review)).toEqual([null, null, null, null]);
    expect(attempt).not.toHaveProperty('interview');
    expect(attempt).not.toHaveProperty('interviewId');
    expect(attempt.schedule.map(event => `${event.request.actorId}:${event.operation}`))
      .toEqual(['A:read', 'B:read', 'A:write', 'B:write']);
    expect(JSON.parse(JSON.stringify(attempt))).toEqual(attempt);

    const next = createSeatAttempt();
    expect(next).toEqual(attempt);
    expect(next).not.toBe(attempt);
    expect(next.initialState).not.toBe(attempt.initialState);
    expect(next.initialState.confirmations).not.toBe(attempt.initialState.confirmations);
    expect(next.review).not.toBe(attempt.review);
    expect(next.scenario.requests).not.toBe(attempt.scenario.requests);
  });
});
