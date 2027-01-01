'use client';

import React, { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { replaySchedule } from '../../lib/constructed/engine';
import {
  DEFAULT_QUESTION,
  createAttemptForQuestion,
  type ExplainQuestion,
} from '../../lib/constructed/question-bank';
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

interface TransferResponse {
  readonly risk: string;
  readonly protection: string;
  readonly messages: string;
  readonly retry: string;
}

interface TransferAttempt {
  readonly number: number;
  readonly response: TransferResponse;
  readonly seatReview: RubricReview;
  readonly libraryReview: RubricReview;
}

interface LibraryTransferProps {
  readonly firstAnswer: FirstAnswer;
  readonly onReset: () => void;
  readonly onNextRandom?: () => void;
  readonly question?: ExplainQuestion;
}

const blankResponse: TransferResponse = { risk: '', protection: '', messages: '', retry: '' };

export default function LibraryTransfer({
  firstAnswer,
  onReset,
  onNextRandom,
  question = DEFAULT_QUESTION,
}: LibraryTransferProps): React.JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState<TransferResponse>(blankResponse);
  const [records, setRecords] = useState<readonly TransferAttempt[]>([]);
  const [answer, setAnswer] = useState<TransferResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const reviewRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const isDefaultSeat = question.id === 'last-seat';
  const transfer = question.transfer;
  const [actorOne, actorTwo] = transfer.actors;
  const number = answer ? records.length : records.length + 1;
  const record = answer ? records[records.length - 1] : undefined;
  const bothReviewed = record !== undefined && reviewComplete(record.seatReview) && reviewComplete(record.libraryReview);
  const missed = record && bothReviewed ? reviewItems.find(item => record.libraryReview[item.id] === 0)
    ?? reviewItems.find(item => record.seatReview[item.id] === 0) : undefined;
  const fixture = createAttemptForQuestion(question);
  const scenario = { ...fixture.scenario, id: transfer.id, resource: transfer.resourceType };
  const result = answer ? replaySchedule(scenario, fixture.schedule) : null;
  const repaired = answer ? replaySchedule(scenario, fixture.schedule, 4, 'conditional-confirm-success') : null;

  useEffect(() => { headingRef.current?.focus(); }, []);

  function commit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (answer) return;
    if (!draft.risk.trim() || !draft.protection.trim() || !draft.messages.trim()) {
      setError(isDefaultSeat
        ? 'Answer all three borrowing questions. Your work is kept.'
        : 'Answer all three transfer questions. Your work is kept.');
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
      <ol className={styles.stepper} aria-label="Lesson progress">
        <li className={`${styles.stepItem} ${styles.stepItemDone}`}><span className={styles.stepNum}>01</span> Predict</li>
        <li className={`${styles.stepItem} ${styles.stepItemDone}`}><span className={styles.stepNum}>02</span> Replay</li>
        <li className={`${styles.stepItem} ${styles.stepItemDone}`}><span className={styles.stepNum}>03</span> Repair</li>
        <li className={`${styles.stepItem} ${styles.stepItemActive}`}><span className={styles.stepNum}>04</span> Transfer</li>
      </ol>
      <p className={styles.eyebrow}>{isDefaultSeat ? `04 / Transfer · Library attempt ${number}` : `04 / Transfer · Attempt ${number}`}</p>
      <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1} className={styles.title}>{transfer.title}</h2>
      {number > 1 && <p>Separate practice attempt {number}. Earlier attempts remain in page memory. This repeats the same problem after feedback; it is not a new independent assessment.</p>}
      <p>{transfer.intro}</p>
      <p>{transfer.rules}</p>
      <section aria-label={isDefaultSeat ? 'Borrowing event log' : 'Transfer event log'} className={styles.card}>
        <h2>{transfer.logHeading}</h2>
        <ol>
          <li>{actorOne} {transfer.readAction}</li>
          <li>{actorTwo} {transfer.readAction}</li>
          <li>{actorOne} {transfer.writeAction}</li>
          <li>{actorTwo} {transfer.writeAction}</li>
        </ol>
      </section>
      <form onSubmit={commit} noValidate>
        <fieldset className={styles.fields} disabled={answer !== null}>
          <legend>Your independent explanation · attempt {number}</legend>
          {([
            { key: 'risk', label: 'What can go wrong?' },
            { key: 'protection', label: isDefaultSeat ? 'What change protects borrowing?' : 'What change protects the invariant?' },
            { key: 'messages', label: isDefaultSeat ? 'What should each reader see?' : 'What should each caller see?' },
          ] as const).map(field =>
            <label key={field.key} htmlFor={`${id}-${field.key}`}>{field.label}
              <textarea id={`${id}-${field.key}`} rows={3} value={draft[field.key]}
                onChange={event => setDraft(previous => ({ ...previous, [field.key]: event.target.value }))} />
            </label>)}
          <details><summary>Optional extension: a retry</summary>
            <label htmlFor={`${id}-retry`}>{transfer.retryPrompt}
              <textarea id={`${id}-retry`} rows={2} value={draft.retry}
                onChange={event => setDraft(previous => ({ ...previous, retry: event.target.value }))} />
            </label>
          </details>
          {error && <p role="alert" ref={errorRef} tabIndex={-1} className={styles.error}>{error}</p>}
          <button type="submit">{answer
            ? (isDefaultSeat ? 'Library response frozen' : 'Transfer response frozen')
            : (isDefaultSeat ? 'Commit library explanation' : 'Commit transfer explanation')}</button>
        </fieldset>
      </form>

      {answer && record && result && repaired && <section ref={reviewRef} tabIndex={-1} aria-labelledby={`${id}-review`}>
        <h2 id={`${id}-review`}>Compare your original explanations · self-review</h2>
        <p>This is human self-review, not an AI grade. Mark each criterion 0 or 1 for each original answer.
          Unscored is different from zero. These marks never become a placement score. Totals appear only after both reviews are complete.</p>
        <div className={styles.lanes}>
          {(['seatReview', 'libraryReview'] as const).map(key => <section className={styles.card} key={key}
            aria-label={key === 'seatReview' ? (isDefaultSeat ? 'Seat explanation review' : 'First explanation review') : (isDefaultSeat ? 'Library explanation review' : 'Transfer explanation review')}>
            <h3>{key === 'seatReview'
              ? (isDefaultSeat ? 'Original seat answer' : `Original ${question.resourceSingular} answer`)
              : (isDefaultSeat ? `Original library answer · attempt ${record.number}` : `Original transfer answer · attempt ${record.number}`)}</h3>
            {key === 'seatReview' ? <>
              <p>{firstAnswer.unsure ? `Unsure: ${firstAnswer.unclear}` : `Predicted count: ${firstAnswer.remaining}; confirmation: ${firstAnswer.recipients}.`}</p>
              <p className={styles.answerText}>{firstAnswer.explanation || 'No explanation supplied with the uncertainty response.'}</p>
            </> : <dl className={styles.answerText}>
              <dt>What can go wrong?</dt><dd>{answer.risk}</dd>
              <dt>{isDefaultSeat ? 'What change protects borrowing?' : 'What change protects the invariant?'}</dt><dd>{answer.protection}</dd>
              <dt>{isDefaultSeat ? 'What should each reader see?' : 'What should each caller see?'}</dt><dd>{answer.messages}</dd>
              {answer.retry && <><dt>Optional retry explanation</dt><dd>{answer.retry}</dd></>}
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
          <p>{isDefaultSeat ? 'Seat explanation' : 'First explanation'}: {reviewTotal(record.seatReview)} / 4. {isDefaultSeat ? 'Library explanation' : 'Transfer explanation'}: {reviewTotal(record.libraryReview)} / 4.</p>
          <p>{missed ? `Follow-up: ${followUps[missed.id]}` : 'Follow-up: test a different order and explain why the same rule still protects the promise.'}</p>
          <p className={styles.muted}>Self-ratings and repeated practice do not establish measured learning gains.</p>
        </section>}
        <details className={styles.sql}>
          <summary>{isDefaultSeat ? 'Compare with the library model' : 'Compare with the transfer model'}</summary>
          <p>The original rule leaves {result.state.remaining} {transfer.unitPlural} available and sends {result.state.confirmations.length} {transfer.confirmVerb}.
            {' '}{transfer.compareOriginalNote}</p>
          <p>The corrected rule leaves {repaired.state.remaining} {transfer.unitPlural} and sends {repaired.state.confirmations.length} confirmation.
            {' '}{transfer.compareRepairedNote}</p>
          <p>A retry repeats a request identity. A real service also needs durable request identity and a consistent reservation transaction. This simulation does not provide retry safety.</p>
        </details>
        <div className={styles.controls}>
          <button type="button" onClick={retry}>{isDefaultSeat ? 'Start separate library attempt' : 'Start separate transfer attempt'}</button>
          <button type="button" disabled={!bothReviewed} onClick={() => window.print()}>Print learning summary</button>
        </div>
        {records.length > 1 && <section aria-label={isDefaultSeat ? 'Earlier library attempts' : 'Earlier transfer attempts'}>
          <h3>Earlier attempts · kept separately</h3>
          <ul>{records.slice(0, -1).map(entry => <li key={entry.number}>{isDefaultSeat ? 'Library' : 'Transfer'} attempt {entry.number}: explanation saved;
            {' '}{reviewComplete(entry.seatReview) && reviewComplete(entry.libraryReview) ? 'both self-reviews complete' : 'self-review unfinished'}.</li>)}</ul>
        </section>}
      </section>}
      <div className={styles.controls}>
        <button type="button" onClick={onReset}>Reset entire lesson</button>
        {onNextRandom && <button type="button" onClick={onNextRandom}>Try another random question</button>}
      </div>
    </div>

    {answer && bothReviewed && <section className={styles.printSummary} aria-label="Printable learning summary">
      <h2 className={styles.title}>Explain it twice · learning summary</h2>
      <p>Human self-review only. Scores are separate from placement scores. No identifying information or free-text answers are included.</p>
      {records.map(entry => <section key={entry.number}>
        <h2>{isDefaultSeat ? 'Library' : 'Transfer'} attempt {entry.number}</h2>
        {reviewComplete(entry.seatReview) && reviewComplete(entry.libraryReview) ? <>
          <p>{isDefaultSeat ? 'Seat explanation' : 'First explanation'}: {reviewTotal(entry.seatReview)} / 4. {isDefaultSeat ? 'Library explanation' : 'Transfer explanation'}: {reviewTotal(entry.libraryReview)} / 4.</p>
          <ul>{reviewItems.map(item => <li key={item.id}>{item.criterion}: first {entry.seatReview[item.id]}, transfer {entry.libraryReview[item.id]}.</li>)}</ul>
        </> : <p>Review incomplete; totals withheld. Unscored is distinct from zero.</p>}
      </section>)}
    </section>}
  </article>;
}
