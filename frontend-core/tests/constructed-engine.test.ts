import { describe, expect, it } from 'vitest';
import { generateSchedules, replaySchedule } from '../lib/constructed/engine';
import { createSeatAttempt } from '../lib/constructed/fixtures';
import type { Schedule } from '../lib/constructed/types';
import { lessonNotes, repairChoices } from '../lib/constructed/lesson';

function label(schedule: Schedule): string {
  return schedule.map(event => `${event.request.actorId}${event.operation === 'read' ? 'r' : 'w'}`).join(' ');
}

describe('constructed stale-write simulator', () => {
  it('the correct policy preserves capacity in all six orders despite stale advisory reads', () => {
    const { scenario } = createSeatAttempt();
    for (const schedule of generateSchedules(scenario)) {
      const replay = replaySchedule(scenario, schedule, 4, 'conditional-confirm-success');
      expect(replay.state.remaining).toBe(0);
      expect(replay.state.confirmations).toHaveLength(1);
      expect(replay.transitions.every(step => step.warning === null)).toBe(true);
      const writes = replay.transitions.filter(step => step.event.operation === 'write');
      expect(writes.map(step => step.writeResult)).toEqual([
        { returnedRows: 1, committed: true }, { returnedRows: 0, committed: false },
      ]);
      expect(writes.map(step => step.outcome)).toEqual(['confirmed', 'rejected']);
    }
  });

  it('ignoring zero rows double-confirms while inventory remains nonnegative', () => {
    const { scenario, schedule } = createSeatAttempt();
    const ignored = replaySchedule(scenario, schedule, 4, 'conditional-ignore-result');
    const repaired = replaySchedule(scenario, schedule, 4, 'conditional-confirm-success');
    expect(ignored.transitions.map(step => step.after.remaining)).toEqual([1, 1, 0, 0]);
    expect(ignored.transitions[3].writeResult).toEqual({ returnedRows: 0, committed: false });
    expect(ignored.transitions[3].outcome).toBe('confirmed');
    expect(ignored.state.confirmations).toHaveLength(2);
    expect(ignored.warning?.code).toBe('capacity-mismatch');
    expect(repaired.transitions[3].readValue).toBe(1);
    expect(repaired.transitions[3].outcome).toBe('rejected');
    expect(repaired.state.confirmations).toHaveLength(1);
    expect(repaired.warning).toBeNull();
    expect(ignored.transitions.map(step => step.event)).toEqual(repaired.transitions.map(step => step.event));
  });

  it('display refresh alone leaves the stale-write counterexample unchanged', () => {
    const { scenario, schedule } = createSeatAttempt();
    expect(replaySchedule(scenario, schedule, 4, 'refresh-display'))
      .toEqual(replaySchedule(scenario, schedule));
    expect(repairChoices.map(choice => choice.policy)).toEqual([
      'refresh-display', 'conditional-ignore-result', 'conditional-confirm-success',
    ]);
    expect(lessonNotes.scope).toContain('two distinct users');
  });

  it('resets deterministically in every mode, including with zero initial inventory', () => {
    const { scenario, schedule, initialState } = createSeatAttempt();
    const policies = ['stale-write', ...repairChoices.map(choice => choice.policy)] as const;
    for (const policy of policies) {
      const first = replaySchedule(scenario, schedule, 4, policy);
      const reset = replaySchedule(scenario, schedule, 0, policy);
      expect(reset).toEqual({ cursor: 0, state: initialState, transitions: [], warning: null });
      expect(replaySchedule(scenario, schedule, 4, policy)).toEqual(first);
      for (const order of generateSchedules(scenario)) {
        const empty = replaySchedule({ ...scenario, capacity: 0 }, order, 4, policy);
        expect(empty.state.remaining).toBe(0);
        expect(empty.state.confirmations).toEqual([]);
        expect(empty.warning).toBeNull();
      }
    }
  });

  it('generates six unique legal orders: four oversell and two serial orders preserve capacity', () => {
    const { scenario } = createSeatAttempt();
    const schedules = generateSchedules(scenario);
    expect(schedules).toHaveLength(6);
    expect(new Set(schedules.map(label)).size).toBe(6);
    expect(schedules.map(schedule => {
      const replay = replaySchedule(scenario, schedule);
      for (const request of scenario.requests) {
        expect(schedule.filter(event => event.request.actorId === request.actorId)
          .map(event => event.operation)).toEqual(['read', 'write']);
      }
      expect(replay.state.remaining).toBe(0);
      return [label(schedule), replay.state.confirmations.length, replay.warning !== null];
    })).toEqual([
      ['Ar Aw Br Bw', 1, false],
      ['Ar Br Aw Bw', 2, true],
      ['Ar Br Bw Aw', 2, true],
      ['Br Ar Aw Bw', 2, true],
      ['Br Ar Bw Aw', 2, true],
      ['Br Bw Ar Aw', 1, false],
    ]);
  });

  it('first warns exactly when the second confirmation becomes visible', () => {
    const { scenario, schedule } = createSeatAttempt();
    const replay = replaySchedule(scenario, schedule);
    expect(replay.transitions.map(step => step.readValue)).toEqual([1, 1, 1, 1]);
    expect(replay.transitions.map(step => step.after.remaining)).toEqual([1, 1, 0, 0]);
    expect(replay.transitions.map(step => step.after.confirmations.length)).toEqual([0, 0, 1, 2]);
    expect(replay.transitions.map(step => step.warning?.code ?? null))
      .toEqual([null, null, null, 'capacity-mismatch']);
    expect(replay.state.confirmations).toEqual([
      { request: scenario.requests[0], eventIndex: 2 },
      { request: scenario.requests[1], eventIndex: 3 },
    ]);
    expect(replay.warning).toEqual({
      code: 'capacity-mismatch', capacity: 1, accountedInventory: 2,
      message: '2 confirmations + 0 remaining differs from capacity 1.',
    });
    replay.transitions.forEach((step, index) => {
      expect(step.event).toEqual(schedule[index]);
      expect(step.before).toEqual(index === 0
        ? createSeatAttempt().initialState : replay.transitions[index - 1].after);
    });
  });

  it('rejects a caller who reads zero in a serial order', () => {
    const { scenario } = createSeatAttempt();
    const schedule = generateSchedules(scenario)[0];
    const replay = replaySchedule(scenario, schedule);
    expect(replay.transitions.map(step => step.readValue)).toEqual([1, 1, 0, 0]);
    expect(replay.transitions.map(step => step.outcome)).toEqual(['read', 'confirmed', 'read', 'rejected']);
    expect(replay.state.confirmations).toHaveLength(1);
    expect(replay.warning).toBeNull();
  });

  it('recomputes previous and next prefixes without mutating inputs or earlier states', () => {
    const { scenario, schedule, initialState } = createSeatAttempt();
    const original = JSON.stringify({ scenario, schedule });
    Object.freeze(scenario);
    schedule.forEach(event => { Object.freeze(event.request); Object.freeze(event); });
    Object.freeze(schedule);
    const earlier = replaySchedule(scenario, schedule, 3);
    const saved = JSON.stringify(earlier);
    const next = replaySchedule(scenario, schedule, earlier.cursor + 1);
    const back = replaySchedule(scenario, schedule, next.cursor - 1);
    expect(next.state.confirmations).toHaveLength(2);
    expect(back).toEqual(earlier);
    expect(back.warning).toBeNull();
    expect(JSON.stringify(earlier)).toBe(saved);
    expect(JSON.stringify({ scenario, schedule })).toBe(original);
    expect(replaySchedule(scenario, schedule, 0).state).toEqual(initialState);
    expect(JSON.parse(JSON.stringify(next))).toEqual(next);
  });

  it('handles zero initial inventory without confirmations or a warning', () => {
    const attempt = createSeatAttempt();
    const scenario = { ...attempt.scenario, capacity: 0 };
    for (const schedule of generateSchedules(scenario)) {
      const replay = replaySchedule(scenario, schedule);
      expect(replay.state.remaining).toBe(0);
      expect(replay.state.confirmations).toEqual([]);
      expect(replay.warning).toBeNull();
    }
  });

  it('rejects invalid capacities, identities, schedules and cursors explicitly', () => {
    const { scenario, schedule } = createSeatAttempt();
    for (const capacity of [-1, 0.5, Infinity, NaN]) {
      expect(() => generateSchedules({ ...scenario, capacity })).toThrow(RangeError);
    }
    expect(() => generateSchedules({ ...scenario, requests: [scenario.requests[0], scenario.requests[0]] }))
      .toThrow('distinct actors');
    expect(() => replaySchedule(scenario, schedule.slice(1))).toThrow('four events');
    expect(() => replaySchedule(scenario, [...schedule].reverse())).toThrow('read once before writing once');
    for (const cursor of [-1, 0.5, 5, NaN]) {
      expect(() => replaySchedule(scenario, schedule, cursor)).toThrow(RangeError);
    }
  });
});
