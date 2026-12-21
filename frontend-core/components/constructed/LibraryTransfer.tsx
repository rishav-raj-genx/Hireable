'use client';

import React, { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createSeatAttempt } from '../../lib/constructed/fixtures';
import { replaySchedule } from '../../lib/constructed/engine';
import type { RubricReview } from '../../lib/constructed/types';
import { emptyReview, followUps, reviewComplete, reviewItems, reviewTotal } from './review';
import styles from './ExplainItTwice.module.css';

export interface FirstAnswer {
  readonly explanation: string;
  readonly unsure: boolean;
  readonly unclear: string;
  readonly remaining: string;
  readonly recipients: string;
}

interface LibraryResponse {
  readonly risk: string;
  readonly protection: string;
  readonly messages: string;
  readonly retry: string;
}

interface TransferAttempt {
  readonly number: number;
  readonly response: LibraryResponse;
  readonly seatReview: RubricReview;
  readonly libraryReview: RubricReview;
}

interface LibraryTransferProps {
  readonly firstAnswer: FirstAnswer;
  readonly onReset: () => void;
}

const blankResponse: LibraryResponse = { risk: '', protection: '', messages: '', retry: '' };

export default function LibraryTransfer({ firstAnswer, onReset }: LibraryTransferProps): React.JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState<LibraryResponse>(blankResponse);
  const [records, setRecords] = useState<readonly TransferAttempt[]>([]);
  const [answer, setAnswer] = useState<LibraryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reviewRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const number = answer ? records.length : records.length + 1;
  const record = answer ? records[records.length - 1] : undefined;
  const bothReviewed = record !== undefined && reviewComplete(record.seatReview) && reviewComplete(record.libraryReview);
  const missed = record && bothReviewed ? reviewItems.find(item => record.libraryReview[item.id] === 0)
    ?? reviewItems.find(item => record.seatReview[item.id] === 0) : undefined;
  const fixture = createSeatAttempt();
  const scenario = { ...fixture.scenario, id: 'last-library-copy', resource: 'library-copy' as const };
  const result = answer ? replaySchedule(scenario, fixture.schedule) : null;
  const repaired = answer ? replaySchedule(scenario, fixture.schedule, 4, 'conditional-confirm-success') : null;

  useEffect(() => { headingRef.current?.focus(); }, []);

  function commit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (answer) return;
    if (!draft.risk.trim() || !draft.protection.trim() || !draft.messages.trim()) {
      setError('Answer all three borrowing questions. Your work is kept.');
      requestAnimationFrame(() => errorRef.current?.focus());
      return;
    }
    setError(null);
    const frozen = { ...draft };
    setAnswer(frozen);
    setRecords(previous => [...previous, { number: previous.length + 1, response: frozen, seatReview: { ...emptyReview }, libraryReview: { ...emptyReview } }]);
    requestAnimationFrame(() => reviewRef.current?.focus());
  }

  function retry(): void {
    setAnswer(null);
    setDraft({ ...blankResponse });
    setError(null);
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  return <article className={styles.lesson} aria-labelledby={`${id}-title`}>
    <div className={styles.noPrint}>
      <p className={styles.eyebrow}>04 / Transfer · Library attempt {number}</p>
      <h1 id={`${id}-title`} ref={headingRef} tabIndex={-1}>The library’s last physical copy</h1>
      {number > 1 && <p>Separate practice attempt {number}. Earlier attempts remain in page memory. This repeats the same problem after feedback; it is not a new independent assessment.</p>}
      <p>Fictional borrowing requests: Noor and Ishan each want the last physical copy of a book.</p>
      <p>The catalogue starts at one. Each request checks the catalogue and saves the available count.
        A request that saved a positive count later sets availability to its saved count minus one and sends “Loan confirmed”.</p>
      <section aria-label="Borrowing event log" className={styles.card}>
        <h2>Requests at the library desk</h2>
        <ol>
          <li>Noor checks the catalogue.</li><li>Ishan checks the catalogue.</li>
          <li>Noor completes the borrowing request using the saved count.</li>
          <li>Ishan completes the borrowing request using the saved count.</li>
        </ol>
      </section>
      <form onSubmit={commit} noValidate>
        <fieldset className={styles.fields} disabled={answer !== null}>
          <legend>Your independent explanation · attempt {number}</legend>
          {([{ key: 'risk', label: 'What can go wrong?' }, { key: 'protection', label: 'What change protects borrowing?' },
            { key: 'messages', label: 'What should each reader see?' }] as const).map(field =>
            <label key={field.key} htmlFor={`${id}-${field.key}`}>{field.label}
              <textarea id={`${id}-${field.key}`} rows={3} value={draft[field.key]}
                onChange={event => setDraft(previous => ({ ...previous, [field.key]: event.target.value }))} />
            </label>)}
          <details><summary>Optional extension: a retry</summary>
            <label htmlFor={`${id}-retry`}>If Noor retries the same borrowing request, is that a different problem? Why?
              <textarea id={`${id}-retry`} rows={2} value={draft.retry}
                onChange={event => setDraft(previous => ({ ...previous, retry: event.target.value }))} />
            </label>
          </details>
          {error && <p role="alert" ref={errorRef} tabIndex={-1} className={styles.error}>{error}</p>}
          <button type="submit">{answer ? 'Library response frozen' : 'Commit library explanation'}</button>
        </fieldset>
      </form>

      {answer && record && result && repaired && <section ref={reviewRef} tabIndex={-1} aria-labelledby={`${id}-review`}>
        <h2 id={`${id}-review`}>Compare your original explanations · self-review</h2>
        <p>This is human self-review, not an AI grade. Mark each criterion 0 or 1 for each original answer.
          Unscored is different from zero. These marks never become a placement score. Totals appear only after both reviews are complete.</p>
        <div className={styles.lanes}>
          {(['seatReview', 'libraryReview'] as const).map(key => <section className={styles.card} key={key}
            aria-label={key === 'seatReview' ? 'Seat explanation review' : 'Library explanation review'}>
            <h3>{key === 'seatReview' ? 'Original seat answer' : `Original library answer · attempt ${record.number}`}</h3>
            {key === 'seatReview' ? <>
              <p>{firstAnswer.unsure ? `Unsure: ${firstAnswer.unclear}` : `Predicted count: ${firstAnswer.remaining}; confirmation: ${firstAnswer.recipients}.`}</p>
              <p className={styles.answerText}>{firstAnswer.explanation || 'No explanation supplied with the uncertainty response.'}</p>
            </> : <dl className={styles.answerText}>
              <dt>What can go wrong?</dt><dd>{answer.risk}</dd><dt>What change protects borrowing?</dt><dd>{answer.protection}</dd>
              <dt>What should each reader see?</dt><dd>{answer.messages}</dd>{answer.retry && <><dt>Optional retry explanation</dt><dd>{answer.retry}</dd></>}
            </dl>}
            {reviewItems.map(item => <div key={item.id} className={styles.rubricItem}>
              <label className={styles.schedule} htmlFor={`${id}-${key}-${item.id}`}>{item.criterion}
                <select id={`${id}-${key}-${item.id}`} value={record[key][item.id] ?? ''} onChange={event => {
                  const value = event.target.value;
                  const score = value === '1' ? 1 : value === '0' ? 0 : null;
                  setRecords(previous => previous.map(entry => entry.number === record.number
                    ? { ...entry, [key]: { ...entry[key], [item.id]: score } } : entry));
                }}>
                  <option value="">Unscored</option><option value="0">0 · Not demonstrated</option><option value="1">1 · Demonstrated</option>
                </select>
              </label>
              <p className={styles.muted}><strong>Example:</strong> {item.example}</p>
              <p className={styles.muted}><strong>Near miss:</strong> {item.nearMiss}</p>
            </div>)}
          </section>)}
        </div>
        {bothReviewed && <section aria-label="Completed review totals">
          <h3>Completed self-review · attempt {record.number}</h3>
          <p>Seat explanation: {reviewTotal(record.seatReview)} / 4. Library explanation: {reviewTotal(record.libraryReview)} / 4.</p>
          <p>{missed ? `Follow-up: ${followUps[missed.id]}` : 'Follow-up: test a different order and explain why the same borrowing rule still protects the promise.'}</p>
          <p className={styles.muted}>Self-ratings and repeated practice do not establish measured learning gains.</p>
        </section>}
        <details className={styles.sql}>
          <summary>Compare with the library model</summary>
          <p>The original rule leaves {result.state.remaining} copies available and sends {result.state.confirmations.length} loan confirmations.
            Both readers saved the same positive count before the writes.</p>
          <p>The corrected rule leaves {repaired.state.remaining} copies and sends {repaired.state.confirmations.length} confirmation.
            Check current availability and reserve atomically; confirm only after a successful change commits.
            In this order Noor receives confirmation; Ishan sees that the copy is unavailable.</p>
          <p>A retry repeats a request identity. A real service also needs durable request identity and a consistent reservation transaction. This simulation does not provide retry safety.</p>
        </details>
        <div className={styles.controls}>
          <button type="button" onClick={retry}>Start separate library attempt</button>
          <button type="button" disabled={!bothReviewed} onClick={() => window.print()}>Print learning summary</button>
        </div>
        {records.length > 1 && <section aria-label="Earlier library attempts">
          <h3>Earlier attempts · kept separately</h3>
          <ul>{records.slice(0, -1).map(entry => <li key={entry.number}>Library attempt {entry.number}: explanation saved;
            {' '}{reviewComplete(entry.seatReview) && reviewComplete(entry.libraryReview) ? 'both self-reviews complete' : 'self-review unfinished'}.</li>)}</ul>
        </section>}
      </section>}
      <div className={styles.controls}><button type="button" onClick={onReset}>Reset entire lesson</button></div>
    </div>

    {answer && bothReviewed && <section className={styles.printSummary} aria-label="Printable learning summary">
      <h1>Explain it twice · learning summary</h1>
      <p>Human self-review only. Scores are separate from placement scores. No identifying information or free-text answers are included.</p>
      {records.map(entry => <section key={entry.number}>
        <h2>Library attempt {entry.number}</h2>
        {reviewComplete(entry.seatReview) && reviewComplete(entry.libraryReview) ? <>
          <p>Seat explanation: {reviewTotal(entry.seatReview)} / 4. Library explanation: {reviewTotal(entry.libraryReview)} / 4.</p>
          <ul>{reviewItems.map(item => <li key={item.id}>{item.criterion}: seat {entry.seatReview[item.id]}, library {entry.libraryReview[item.id]}.</li>)}</ul>
        </> : <p>Review incomplete; totals withheld. Unscored is distinct from zero.</p>}
      </section>)}
    </section>}
  </article>;
}
