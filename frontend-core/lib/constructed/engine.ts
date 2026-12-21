import type {
  CapacityWarning, EventTransition, LessonEvent, LessonReplay, LessonState,
  ReservationPolicy, Scenario, Schedule,
} from './types';

function validateScenario(scenario: Scenario): void {
  if (!Number.isSafeInteger(scenario.capacity) || scenario.capacity < 0) {
    throw new RangeError('Capacity must be a nonnegative safe integer.');
  }
  const [a, b] = scenario.requests;
  if (a.actorId === b.actorId || !a.requestId.trim() || !b.requestId.trim()
    || a.requestId === b.requestId) {
    throw new Error('The scenario requires two distinct actors and request identities.');
  }
}

/** Enumerates orders, not probabilities of real concurrent execution. */
export function generateSchedules(scenario: Scenario): readonly Schedule[] {
  validateScenario(scenario);
  const [a, b] = scenario.requests;
  const laneA: Schedule = [
    { request: a, operation: 'read' }, { request: a, operation: 'write' },
  ];
  const laneB: Schedule = [
    { request: b, operation: 'read' }, { request: b, operation: 'write' },
  ];
  function merge(left: Schedule, right: Schedule, prefix: Schedule): Schedule[] {
    const [nextLeft, ...restLeft] = left;
    const [nextRight, ...restRight] = right;
    if (!nextLeft && !nextRight) return [prefix];
    return [
      ...(nextLeft ? merge(restLeft, right, [...prefix, nextLeft]) : []),
      ...(nextRight ? merge(left, restRight, [...prefix, nextRight]) : []),
    ];
  }
  return merge(laneA, laneB, []);
}

function validateSchedule(scenario: Scenario, schedule: Schedule): void {
  if (schedule.length !== 4) throw new Error('A schedule must contain exactly four events.');
  for (const request of scenario.requests) {
    const events = schedule.filter(event => event.request.actorId === request.actorId);
    if (events.length !== 2 || events[0].operation !== 'read'
      || events[1].operation !== 'write'
      || events.some(event => event.request.requestId !== request.requestId)) {
      throw new Error('Each request must read once before writing once.');
    }
  }
}

function capacityWarning(scenario: Scenario, state: LessonState): CapacityWarning | null {
  const accountedInventory = state.remaining + state.confirmations.length;
  return accountedInventory === scenario.capacity ? null : {
    code: 'capacity-mismatch',
    capacity: scenario.capacity,
    accountedInventory,
    message: `${state.confirmations.length} confirmations + ${state.remaining} remaining differs from capacity ${scenario.capacity}.`,
  };
}

function transition(
  scenario: Scenario, before: LessonState, event: LessonEvent, eventIndex: number,
  policy: ReservationPolicy,
): EventTransition {
  const actor = event.request.actorId;
  const readValue = event.operation === 'read' ? before.remaining : before.cachedReads[actor];
  if (readValue === null) throw new Error('A write requires a preceding read.');
  const conditional = policy === 'conditional-ignore-result' || policy === 'conditional-confirm-success';
  const changed = event.operation === 'write' && (conditional ? before.remaining > 0 : readValue > 0);
  // The write event models an atomic update and its successful commit together.
  const writeResult: EventTransition['writeResult'] = event.operation === 'read' ? null : {
    returnedRows: changed ? 1 : 0,
    committed: changed,
  };
  const confirmed = policy === 'conditional-confirm-success'
    ? writeResult?.returnedRows === 1 && writeResult.committed
    : readValue > 0;
  const outcome = event.operation === 'read' ? 'read' : confirmed ? 'confirmed' : 'rejected';
  const after: LessonState = event.operation === 'read' ? {
    ...before, cachedReads: { ...before.cachedReads, [actor]: readValue },
  } : {
    ...before,
    remaining: changed ? (conditional ? before.remaining : readValue) - 1 : before.remaining,
    confirmations: confirmed
      ? [...before.confirmations, { request: event.request, eventIndex }] : before.confirmations,
  };
  return { eventIndex, event, before, after, readValue, outcome, writeResult, warning: capacityWarning(scenario, after) };
}

/** Previous/next replay uses a new immutable prefix, never an inverse mutation. */
export function replaySchedule(
  scenario: Scenario, schedule: Schedule, cursor: number = schedule.length,
  policy: ReservationPolicy = 'stale-write',
): LessonReplay {
  validateScenario(scenario);
  validateSchedule(scenario, schedule);
  if (!Number.isInteger(cursor) || cursor < 0 || cursor > schedule.length) {
    throw new RangeError('Replay cursor must be an integer within the schedule.');
  }
  const initial: LessonReplay = {
    cursor: 0,
    state: { remaining: scenario.capacity, cachedReads: { A: null, B: null }, confirmations: [] },
    transitions: [],
    warning: null,
  };
  return schedule.slice(0, cursor).reduce<LessonReplay>((replay, event, eventIndex) => {
    const step = transition(scenario, replay.state, event, eventIndex, policy);
    return {
      cursor: eventIndex + 1,
      state: step.after,
      transitions: [...replay.transitions, step],
      warning: step.warning,
    };
  }, initial);
}
