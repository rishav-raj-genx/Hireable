'use client';

import React, { useId, useRef, useState, type FormEvent } from 'react';
import { generateSchedules, replaySchedule } from '../../lib/constructed/engine';
import { lessonNotes } from '../../lib/constructed/lesson';
import {
  DEFAULT_QUESTION,
  createAttemptForQuestion,
  type ExplainQuestion,
} from '../../lib/constructed/question-bank';
import type { EventTransition, LessonReplay, RepairChoice, ReservationPolicy, Schedule } from '../../lib/constructed/types';
import styles from './ExplainItTwice.module.css';

interface RepairExperimentProps {
  readonly scheduleIndex: number;
  readonly onSelectSchedule: (index: number) => void;
  readonly onRepairFocus?: () => void;
  readonly question?: ExplainQuestion;
}

function orderLabel(schedule: Schedule): string {
  return schedule.map(event => `${event.request.actorId} ${event.operation === 'read' ? 'reads' : 'writes'}`).join(' → ');
}

function explainOutcome(replay: LessonReplay): string {
  if (!replay.warning) return `Capacity preserved: ${replay.state.confirmations.map(item => item.request.actorId).join(' and ')} confirmed; the other request was rejected.`;
  const falsePromise = replay.transitions.find(step => step.outcome === 'confirmed' && step.writeResult?.returnedRows === 0);
  if (falsePromise) return `${falsePromise.event.request.actorId} received confirmation even though its update returned 0 rows. No reservation change committed for that request.`;
  return `${replay.state.confirmations.map(item => item.request.actorId).join(' and ')} each read a positive count and confirmed using saved values. ${replay.state.confirmations.length} confirmations plus ${replay.state.remaining} remaining exceeds capacity.`;
}

function describeStep(step: EventTransition, policy: ReservationPolicy): string {
  const actor = step.event.request.actorId;
  if (step.event.operation === 'read') return `${actor} reads ${step.readValue} and saves it. Inventory: ${step.after.remaining}.`;
  const conditional = policy === 'conditional-ignore-result' || policy === 'conditional-confirm-success';
  const action = conditional ? `${actor} checks current inventory ${step.before.remaining} atomically.`
    : `${actor} attempts a write using saved ${step.readValue}.`;
  return `${action} Inventory: ${step.before.remaining} → ${step.after.remaining}. Returned rows: ${step.writeResult?.returnedRows}. Reservation change committed: ${step.writeResult?.committed ? 'yes' : 'no'}. ${step.outcome === 'confirmed' ? 'Confirmation sent.' : 'Request rejected; no confirmation.'}`;
}

export default function RepairExperiment({
  scheduleIndex,
  onSelectSchedule,
  question = DEFAULT_QUESTION,
  onRepairFocus,
}: RepairExperimentProps): React.JSX.Element {
  const id = useId();
  const [choice, setChoice] = useState<RepairChoice | null>(null);
  const [tested, setTested] = useState<RepairChoice | null>(null);
  const [showSix, setShowSix] = useState<boolean>(false);
  const [traceOpen, setTraceOpen] = useState<boolean>(false);
  const [error, setError] = useState<boolean>(false);
  const traceRef = useRef<HTMLElement>(null);
  const comparisonRef = useRef<HTMLElement>(null);
  const attempt = createAttemptForQuestion(question);
  const schedules = generateSchedules(attempt.scenario);
  const schedule = schedules[scheduleIndex];
  const original = replaySchedule(attempt.scenario, schedule);
  const patched = tested ? replaySchedule(attempt.scenario, schedule, schedule.length, tested.policy) : null;
  const allOrders = tested && showSix ? schedules.map(order => ({
    original: replaySchedule(attempt.scenario, order),
    patched: replaySchedule(attempt.scenario, order, order.length, tested.policy),
  })) : [];

  function testChoice(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!choice) {
      setError(true);
      return;
    }
    setError(false);
    setTested(choice);
    setShowSix(false);
    setTraceOpen(false);
    requestAnimationFrame(() => comparisonRef.current?.focus());
  }

  function openTrace(index: number): void {
    onSelectSchedule(index);
    setTraceOpen(true);
    requestAnimationFrame(() => traceRef.current?.focus());
  }

  return <section onFocus={onRepairFocus} className={styles.replay} aria-labelledby={`${id}-title`}>
    <p className={styles.eyebrow}>03 / Repair</p>
    <h2 id={`${id}-title`}>Which fix protects the promise?</h2>
    <p>A confirmation must mean the request secured one available unit. Choose a rule, then challenge it using the same execution order.</p>
    <form onSubmit={testChoice}>
      <fieldset className={styles.fields}>
        <legend>Proposed fix</legend>
        {question.repairChoices.map(option => <label key={option.policy} className={styles.check}>
          <input type="radio" name={`${id}-fix`} checked={choice?.policy === option.policy} onChange={() => {
            setChoice(option);
            setTested(null);
            setShowSix(false);
            setTraceOpen(false);
            setError(false);
          }} />{option.label}
        </label>)}
        {error && <p role="alert" className={styles.error}>Choose a proposed fix before testing it.</p>}
        <button type="submit">Test chosen fix</button>
      </fieldset>
    </form>

    {tested && patched && <>
      <section ref={comparisonRef} tabIndex={-1} aria-labelledby={`${id}-comparison`}>
        <h3 id={`${id}-comparison`}>Original and chosen fix · same order</h3>
        <p>{orderLabel(schedule)}</p>
        <p><strong>Chosen fix:</strong> {tested.label}</p>
        <div className={styles.lanes}>
          {[{ label: 'Original rule', replay: original }, { label: 'Chosen fix', replay: patched }].map(item =>
            <section className={styles.card} key={item.label} aria-label={`${item.label} outcome`}>
              <h4>{item.label}</h4>
              <p>Remaining: {item.replay.state.remaining} · Confirmations: {item.replay.state.confirmations.length}</p>
              <p><strong>{item.replay.warning ? '⚠ Promise broken' : 'Capacity preserved for this order'}</strong></p>
              <p>{explainOutcome(item.replay)}</p>
            </section>)}
        </div>
        <p>{tested.explanation}</p>
        {!patched.warning && <p>This order passed. One passing order does not establish that the fix protects every modelled order. Try all six orders.</p>}
        <div className={styles.controls}>
          <button type="button" onClick={() => setShowSix(true)}>Try all six orders</button>
          <button type="button" onClick={() => openTrace(scheduleIndex)}>Open exact trace for this order</button>
        </div>
      </section>

      {showSix && <section aria-labelledby={`${id}-six`}>
        <h3 id={`${id}-six`}>Six-order comparison</h3>
        <p role="status">Chosen fix preserves capacity in {allOrders.filter(item => !item.patched.warning).length} of {allOrders.length} modelled orders.</p>
        <p className={styles.muted}>{lessonNotes.enumeration}</p>
        <table className={styles.resultsTable}>
          <caption>Final remaining {question.resourcePlural} / confirmations. Every row uses the same order for both rules.</caption>
          <thead><tr><th scope="col">Execution order</th><th scope="col">Original</th><th scope="col">Chosen fix</th><th scope="col">Why / trace</th></tr></thead>
          <tbody>{allOrders.map((item, index) => <tr key={index}>
            <th scope="row">{orderLabel(schedules[index])}</th>
            <td>{item.original.state.remaining} / {item.original.state.confirmations.length}</td>
            <td>{item.patched.state.remaining} / {item.patched.state.confirmations.length}<br />{item.patched.warning ? '⚠ Failed' : 'Passed'}</td>
            <td>{explainOutcome(item.patched)}
              <button type="button" aria-controls={`${id}-trace`} onClick={() => openTrace(index)}>
                {item.patched.warning ? 'Inspect failed order' : 'Inspect order'} {index + 1}
              </button>
            </td>
          </tr>)}</tbody>
        </table>
        {allOrders.every(item => !item.patched.warning) && <p>All six orders preserve capacity with one confirmation each.
          The database checks the current value and reduces it in one atomic operation.
          The earlier display read is advisory. The caller confirms only when a row is returned and the change commits;
          zero returned rows means no reservation and no confirmation.</p>}
      </section>}

      {traceOpen && <section id={`${id}-trace`} ref={traceRef} tabIndex={-1} aria-labelledby={`${id}-trace-title`}>
        <h3 id={`${id}-trace-title`}>Exact trace · order {scheduleIndex + 1}</h3>
        <p>{orderLabel(schedule)}</p>
        <p className={styles.muted}>All events are shown below. The manual replay above restarts at step zero for this selected order.</p>
        <div className={styles.lanes}>
          {[{ label: 'Original trace', replay: original, policy: 'stale-write' as const },
            { label: 'Chosen fix trace', replay: patched, policy: tested.policy }].map(item =>
            <section key={item.label} aria-label={item.label}>
              <h4>{item.label}</h4>
              <ol className={styles.history}>{item.replay.transitions.map(step => <li key={step.eventIndex} className={step.warning ? styles.failedEvent : undefined}>
                {describeStep(step, item.policy)}
                {step.warning && <strong>⚠ Capacity violated: {step.warning.message}</strong>}
              </li>)}</ol>
            </section>)}
        </div>
      </section>}

      <details className={styles.sql}>
        <summary>Optional: the database rule in SQL</summary>
        <p>{question.repairSummary}</p>
        <pre><code>{question.sqlSnippet}</code></pre>
        <p>{lessonNotes.scope}</p>
        <p>{lessonNotes.retries}</p>
      </details>
    </>}
  </section>;
}
