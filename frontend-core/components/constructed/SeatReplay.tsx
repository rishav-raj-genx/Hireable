'use client';

import React, { useEffect, useId, useState } from 'react';
import { generateSchedules, replaySchedule } from '../../lib/constructed/engine';
import {
  DEFAULT_QUESTION,
  createAttemptForQuestion,
  type ExplainQuestion,
} from '../../lib/constructed/question-bank';
import type { EventTransition, Schedule } from '../../lib/constructed/types';
import styles from './ExplainItTwice.module.css';
import RepairExperiment from './RepairExperiment';

interface SeatReplayProps {
  readonly predictedRemaining: number | null;
  readonly predictedRecipients: readonly string[] | null;
  readonly onRepairFocusChange?: (active: boolean) => void;
  readonly question?: ExplainQuestion;
}

function orderLabel(schedule: Schedule): string {
  return schedule.map(event => `${event.request.actorId} ${event.operation === 'read' ? 'reads' : 'writes'}`).join(' → ');
}

function describeEvent(step: EventTransition): string {
  const actor = step.event.request.actorId;
  if (step.outcome === 'read') {
    return `${actor} reads ${step.readValue} and saves it. Inventory stays at ${step.after.remaining}.`;
  }
  if (step.outcome === 'rejected') {
    return `${actor} saved ${step.readValue}, so the request is rejected without a write or confirmation. Inventory stays at ${step.after.remaining}.`;
  }
  return `${actor} uses saved ${step.readValue} minus one to write ${step.after.remaining} (previously ${step.before.remaining}), commits and receives confirmation.`;
}

export default function SeatReplay({
  predictedRemaining,
  predictedRecipients,
  question = DEFAULT_QUESTION,
  onRepairFocusChange,
}: SeatReplayProps): React.JSX.Element {
  const id = useId();
  const [scheduleIndex, setScheduleIndex] = useState<number>(1);
  const [cursor, setCursor] = useState<number>(0);
  const [playing, setPlaying] = useState<boolean>(false);
  const attempt = createAttemptForQuestion(question);
  const schedules = generateSchedules(attempt.scenario);
  const schedule = schedules[scheduleIndex];
  const replay = replaySchedule(attempt.scenario, schedule, cursor);
  const current = replay.transitions[cursor - 1];
  const complete = cursor === schedule.length;
  const actors = replay.state.confirmations.map(item => item.request.actorId);
  const matches = predictedRemaining === replay.state.remaining && predictedRecipients !== null
    && predictedRecipients.length === actors.length && actors.every(actor => predictedRecipients.includes(actor));

  useEffect(() => {
    if (!playing) return;
    if (cursor === 4) {
      setPlaying(false);
      return;
    }
    const timer = window.setInterval(() => setCursor(previous => Math.min(previous + 1, 4)), 1400);
    return () => window.clearInterval(timer);
  }, [playing, cursor]);

  function move(nextCursor: number): void {
    setPlaying(false);
    setCursor(nextCursor);
  }

  return (
    <section className={styles.replay} aria-labelledby={`${id}-title`}>
      <p className={styles.eyebrow}>02 / Investigate · Original response stays frozen</p>
      <h2 id={`${id}-title`}>Replay the requests</h2>
      <label className={styles.schedule} htmlFor={`${id}-schedule`}>Execution order
        <select onFocus={() => onRepairFocusChange?.(false)} id={`${id}-schedule`} value={scheduleIndex} onChange={event => {
          setScheduleIndex(Number(event.target.value));
          move(0);
        }}>
          {schedules.map((order, index) => <option key={orderLabel(order)} value={index}>{orderLabel(order)}</option>)}
        </select>
      </label>
      <div className={styles.controls} aria-label="Replay controls" onFocus={() => onRepairFocusChange?.(false)}>
        <button type="button" disabled={cursor === 0} onClick={() => move(cursor - 1)}>Back</button>
        <button type="button" disabled={complete} onClick={() => move(cursor + 1)}>Next</button>
        <button type="button" onClick={() => move(0)}>Restart replay</button>
        <button type="button" disabled={complete} onClick={() => setPlaying(previous => !previous)}>{playing ? 'Pause' : 'Play automatically'}</button>
      </div>
      <p className={styles.muted}>{playing ? 'Automatic playback · one event every 1.4 seconds.' : 'Manual mode · advance one event at a time.'}</p>

      <div role="status" aria-live="polite" aria-atomic="true" className={styles.replayStatus}>
        <p><strong>Step {cursor} of {schedule.length} · Shared inventory: {replay.state.remaining}</strong></p>
        <p>{current ? describeEvent(current) : 'No events yet. Both users have not read the count.'}</p>
        {current?.warning && <p className={styles.error}><span aria-hidden="true">⚠ </span>Capacity violated at this step: {current.warning.message}</p>}
      </div>

      <div className={styles.lanes}>
        {attempt.scenario.requests.map(request => {
          const steps = replay.transitions.filter(step => step.event.request.actorId === request.actorId);
          const last = steps[steps.length - 1];
          return <section className={`${styles.card} ${current?.event.request.actorId === request.actorId ? styles.activeLane : ''}`}
            key={request.actorId} aria-label={`Replay user ${request.actorId}`}>
            <h3>User {request.actorId}{current?.event.request.actorId === request.actorId ? ' · Current event' : ''}</h3>
            <p>Cached read: <strong>{replay.state.cachedReads[request.actorId] ?? 'Not read yet'}</strong></p>
            <p>{!last ? 'Waiting to read.' : last.outcome === 'read' ? 'Read complete; write pending.'
              : last.outcome === 'confirmed' ? 'Write committed; confirmation sent.' : 'Request rejected; no confirmation.'}</p>
          </section>;
        })}
      </div>

      <section aria-labelledby={`${id}-confirmations`}>
        <h3 id={`${id}-confirmations`}>Confirmations ({actors.length})</h3>
        {actors.length === 0 ? <p>No confirmations yet.</p> : <ul>{replay.state.confirmations.map(item =>
          <li key={item.request.actorId}>User {item.request.actorId} · confirmed at step {item.eventIndex + 1}</li>)}</ul>}
      </section>

      <section aria-labelledby={`${id}-history`}>
        <h3 id={`${id}-history`}>Text history</h3>
        {cursor === 0 ? <p>No events have run.</p> : <ol className={styles.history}>{replay.transitions.map(step =>
          <li key={step.eventIndex} className={step.warning ? styles.failedEvent : undefined}
            aria-current={step.eventIndex === cursor - 1 ? 'step' : undefined}>
            {describeEvent(step)} {step.warning && <strong><span aria-hidden="true">⚠ </span>Capacity violated: {step.warning.message}</strong>}
          </li>)}</ol>}
      </section>

      <section className={styles.comparison} aria-labelledby={`${id}-comparison`}>
        <h3 id={`${id}-comparison`}>This order compared with your first prediction</h3>
        {!complete ? <p>Replay in progress. Run all {schedule.length} events to compare this order’s final outcome with your frozen prediction.</p> : <>
          <p>This order ends with {replay.state.remaining} {question.resourcePlural} left and {actors.length} confirmation{actors.length === 1 ? '' : 's'}: {actors.join(' and ') || 'neither user'}.</p>
          {predictedRemaining === null ? <p>You marked uncertainty. Use the reads and writes in the history to revisit your question.</p> : <>
            {predictedRemaining === -1 && <p>You predicted −1. {replay.transitions.filter(step => step.outcome === 'confirmed')
              .map(step => `${step.event.request.actorId} writes ${step.after.remaining} from saved ${step.readValue}`).join('; ')}.
              {' '}These are cached-value writes, not two decrements of the current count.</p>}
            {predictedRemaining === 0 && predictedRecipients?.length === 1 && actors.length === 2 &&
              <p>The final number alone hid the extra promise: the count is {replay.state.remaining}, but {actors.join(' and ')} each received confirmation after reading a positive count.</p>}
            {matches ? <p>Your prediction matches this order. Which ordering {replay.warning ? 'avoids the extra promise' : 'allows the extra promise'}? Change the execution order to test it.</p>
              : <p>Your frozen prediction differs from this order. Compare each cached read with the write and confirmation that follows.</p>}
          </>}
          <p>{replay.warning ? `${actors.length} confirmations plus ${replay.state.remaining} remaining exceeds the original capacity of ${attempt.scenario.capacity}.`
            : `Capacity is preserved: ${actors.length} confirmation plus ${replay.state.remaining} remaining equals ${attempt.scenario.capacity}.`}</p>
        </>}
      </section>
      <RepairExperiment
        onRepairFocus={() => onRepairFocusChange?.(true)}
        question={question}
        scheduleIndex={scheduleIndex}
        onSelectSchedule={index => {
          setScheduleIndex(index);
          move(0);
        }}
      />
    </section>
  );
}
