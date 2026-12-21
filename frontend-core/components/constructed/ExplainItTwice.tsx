'use client';

import React, { useId, useRef, useState, type FormEvent } from 'react';
import { createSeatAttempt } from '../../lib/constructed/fixtures';
import { replaySchedule } from '../../lib/constructed/engine';
import styles from './ExplainItTwice.module.css';
import SeatReplay from './SeatReplay';
import LibraryTransfer from './LibraryTransfer';

type Recipients = '' | 'neither' | 'A' | 'B' | 'both';
type Confidence = '' | 'low' | 'medium' | 'high';

interface Response {
  readonly unsure: boolean;
  readonly remaining: string;
  readonly recipients: Recipients;
  readonly explanation: string;
  readonly unclear: string;
  readonly confidence: Confidence;
}

const initialResponse: Response = {
  unsure: false, remaining: '', recipients: '', explanation: '', unclear: '', confidence: '',
};

export default function ExplainItTwice(): React.JSX.Element {
  const [session, setSession] = useState<number>(1);
  return <LessonSession key={session} onReset={() => setSession(previous => previous + 1)} />;
}

interface LessonSessionProps {
  readonly onReset: () => void;
}

function LessonSession({ onReset }: LessonSessionProps): React.JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState<Response>(initialResponse);
  const [committed, setCommitted] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [transferStarted, setTransferStarted] = useState<boolean>(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const feedbackRef = useRef<HTMLElement>(null);
  const attempt = createSeatAttempt();

  function update<K extends keyof Response>(key: K, value: Response[K]): void {
    setDraft(previous => ({ ...previous, [key]: value }));
  }

  function commit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (committed) return;
    const message = draft.unsure
      ? (!draft.unclear.trim() ? 'Say what is unclear before committing. Your other answers are kept.' : null)
      : (!draft.remaining.trim() || !Number.isSafeInteger(Number(draft.remaining))
        ? 'Enter a whole number for the final count. Your other answers are kept.'
        : !draft.recipients ? 'Choose who receives confirmation. Your other answers are kept.'
          : !draft.explanation.trim() ? 'Add a short explanation. Your other answers are kept.' : null);
    setError(message);
    if (message) {
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }
    setCommitted({ ...draft });
    requestAnimationFrame(() => feedbackRef.current?.focus());
  }

  // Do not compute or mount the solution until the first response is frozen.
  const result = committed ? replaySchedule(attempt.scenario, attempt.schedule) : null;
  const confirmedActors = result?.state.confirmations.map(item => item.request.actorId) ?? [];
  const actualRecipients: Recipients = confirmedActors.length === 2 ? 'both' : confirmedActors[0] ?? 'neither';

  if (transferStarted && committed) return <LibraryTransfer firstAnswer={committed} onReset={onReset} />;

  return (
    <article className={styles.lesson} aria-labelledby={`${id}-title`}>
      <header>
        <p className={styles.eyebrow}>Explain it twice · 01 / Predict</p>
        <h1 id={`${id}-title`}>One seat. Two requests.</h1>
        <p>There is one seat left. A and B each try to book it. What will this code do?</p>
      </header>

      <aside className={styles.quote} aria-label="Fictional interview answer">
        <p className={styles.eyebrow}>Fictional interview answer</p>
        <blockquote>“I put it inside a transaction, so only one person can get the seat.”</blockquote>
      </aside>

      <section aria-labelledby={`${id}-rules`}>
        <h2 id={`${id}-rules`}>The rule each user follows</h2>
        <p>Each transaction reads the count and remembers it. If that saved count is positive,
          it writes the saved count minus one, commits and sends confirmation. Otherwise it rejects the request.</p>
        <div className={styles.lanes}>
          {attempt.scenario.requests.map(request => (
            <section className={styles.card} key={request.actorId} aria-label={`User ${request.actorId}`}>
              <h3>User {request.actorId}</h3>
              <ol>
                <li>Read and save the seat count.</li>
                <li>Attempt the write using that saved count.</li>
              </ol>
            </section>
          ))}
        </div>
        <p className={styles.order}><strong>Execution order:</strong> A reads → B reads → A writes → B writes.</p>
        <p className={styles.muted}>Simplified single-row model, two distinct users. Writes include successful commits.
          Each user makes one request; retries are outside this model.</p>
      </section>

      <form onSubmit={commit} noValidate aria-labelledby={`${id}-predict`}>
        <h2 id={`${id}-predict`}>Commit your first response</h2>
        <p>Your response stays in this page’s memory. Committing freezes it and reveals the outcome.</p>
        <fieldset disabled={committed !== null} className={styles.fields}>
          <legend>Your prediction</legend>
          <div className={styles.lanes}>
            <label htmlFor={`${id}-count`}>Final seat count
              <input id={`${id}-count`} type="number" step="1" value={draft.remaining}
                onChange={event => update('remaining', event.target.value)} />
            </label>
            <label htmlFor={`${id}-recipients`}>Who receives confirmation?
              <select id={`${id}-recipients`} value={draft.recipients}
                onChange={event => update('recipients', event.target.value as Recipients)}>
                <option value="">Choose an outcome</option>
                <option value="neither">Neither user</option>
                <option value="A">Only A</option>
                <option value="B">Only B</option>
                <option value="both">Both A and B</option>
              </select>
            </label>
          </div>
          <label htmlFor={`${id}-explanation`}>Why do you expect that outcome?
            <textarea id={`${id}-explanation`} rows={3} value={draft.explanation}
              onChange={event => update('explanation', event.target.value)} />
          </label>
          <label className={styles.check} htmlFor={`${id}-unsure`}>
            <input id={`${id}-unsure`} type="checkbox" checked={draft.unsure}
              onChange={event => update('unsure', event.target.checked)} /> I’m unsure
          </label>
          {draft.unsure && <div><label htmlFor={`${id}-unclear`}>What is unclear?
            <textarea id={`${id}-unclear`} aria-describedby={`${id}-unclear-hint`} rows={3} value={draft.unclear}
              onChange={event => update('unclear', event.target.value)} />
          </label><p id={`${id}-unclear-hint`} className={styles.muted}>You can commit this uncertainty without guessing a count or recipient.</p></div>}
          <label htmlFor={`${id}-confidence`}>Confidence (optional)
            <select id={`${id}-confidence`} value={draft.confidence}
              onChange={event => update('confidence', event.target.value as Confidence)}>
              <option value="">Prefer not to say</option>
              <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option>
            </select>
          </label>
          {error && <p className={styles.error} ref={errorRef} tabIndex={-1} role="alert">{error}</p>}
          <button type="submit">{committed ? 'First response frozen' : 'Commit first response'}</button>
        </fieldset>
      </form>

      {committed && result && (
        <section className={styles.feedback} ref={feedbackRef} tabIndex={-1} aria-labelledby={`${id}-outcome`}>
          <p className={styles.eyebrow}>First response frozen · Original order outcome</p>
          <h2 id={`${id}-outcome`}>{result.state.remaining} seats left. Confirmation: {confirmedActors.join(' and ')}.</h2>
          {committed.unsure ? <p>You marked uncertainty: “{committed.unclear}”. Compare it with the saved reads below.</p> : <>
            <p>{Number(committed.remaining) === result.state.remaining
              ? 'Your final count matches the model.'
              : Number(committed.remaining) === -1
                ? 'You predicted −1. These writes use a saved count; they do not each subtract from the current count.'
                : `You predicted ${committed.remaining} seats left. Compare each saved read with the final count.`}</p>
            <p>{committed.recipients === actualRecipients
              ? 'Your confirmation prediction matches the model. Which ordering would avoid the extra promise?'
              : 'Your confirmation prediction differs: both users read a positive count, so both send confirmation. The final count alone hides the extra promise.'}</p>
          </>}
          <p>{result.transitions.filter(step => step.event.operation === 'read')
            .map(step => `${step.event.request.actorId} saved ${step.readValue}`).join('; ')}.
            {' '}Each writes its saved value minus one. Writing zero twice leaves zero, while both users receive confirmation.</p>
          <p className={styles.muted}>Feedback compares your structured predictions with the simulator.
            Your explanation is preserved above for reflection; it is not automatically graded or reviewed by an AI.</p>
          <SeatReplay predictedRemaining={committed.unsure ? null : Number(committed.remaining)}
            predictedRecipients={committed.unsure ? null : committed.recipients === 'both' ? ['A', 'B']
              : committed.recipients === 'neither' ? [] : [committed.recipients]} />
          <div className={styles.controls}>
            <button type="button" onClick={() => setTransferStarted(true)}>Try the library problem independently</button>
          </div>
        </section>
      )}
    </article>
  );
}
