'use client';

import React, { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { replaySchedule } from '../../lib/constructed/engine';
import {
  DEFAULT_QUESTION,
  QUESTION_BANK,
  QUESTION_CATEGORIES,
  createAttemptForQuestion,
  pickRandomQuestion,
  type ExplainQuestion,
  type QuestionCategory,
} from '../../lib/constructed/question-bank';
import styles from './ExplainItTwice.module.css';
import SeatReplay from './SeatReplay';
import LibraryTransfer from './LibraryTransfer';
import NonSoftwareExplainTwice from './NonSoftwareExplainTwice';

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

const LOADER_SEGMENTS = Array.from({ length: 5 }, (_, i) => {
  const centerAngleDeg = i * 72 - 90;
  const halfSpanDeg = 25;
  const startAngle = ((centerAngleDeg - halfSpanDeg) * Math.PI) / 180;
  const endAngle = ((centerAngleDeg + halfSpanDeg) * Math.PI) / 180;
  const r = 44;
  const cx = 60;
  const cy = 60;
  const x1 = cx + r * Math.cos(startAngle);
  const y1 = cy + r * Math.sin(startAngle);
  const x2 = cx + r * Math.cos(endAngle);
  const y2 = cy + r * Math.sin(endAngle);
  const colors = ['#D93829', '#A8A29E', '#78716C', '#D93829', '#57534E'];
  return {
    d: `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    stroke: colors[i],
  };
});

const LAST_QUESTION = 'hireable.explain-it-twice.last-question';
let lastInMemory: string | undefined;

function previousQuestion(rememberInTab: boolean): string | undefined {
  if (!rememberInTab) return lastInMemory;
  try {
    return window.sessionStorage.getItem(LAST_QUESTION) ?? lastInMemory;
  } catch {
    // Some browsers deny storage for downloaded HTML.
    return lastInMemory;
  }
}

export type ExplainTrack = 'software' | 'non-software';

interface ExplainItTwiceProps {
  readonly randomizeOnMount?: boolean;
  readonly showBankControls?: boolean;
  readonly rememberInTab?: boolean;
  readonly topicHint?: string | null;
  readonly initialTrack?: ExplainTrack;
}

export default function ExplainItTwice({
  randomizeOnMount = false,
  showBankControls = false,
  rememberInTab = false,
  topicHint = null,
  initialTrack = 'software',
}: ExplainItTwiceProps): React.JSX.Element {
  const [track, setTrack] = useState<ExplainTrack>(initialTrack);
  const [question, setQuestion] = useState<ExplainQuestion | null>(randomizeOnMount ? null : DEFAULT_QUESTION);
  const [selectedCategory, setSelectedCategory] = useState<QuestionCategory | 'all'>('all');
  const [session, setSession] = useState(0);
  const initialTopic = useRef(topicHint);

  useEffect(() => {
    if (!question) {
      setQuestion(pickRandomQuestion({ topicHint: initialTopic.current, excludeId: previousQuestion(rememberInTab) }));
      return;
    }
    if (!showBankControls) return;
    lastInMemory = question.id;
    if (rememberInTab) {
      try {
        window.sessionStorage.setItem(LAST_QUESTION, question.id);
      } catch {
        // Keep the in-memory exclusion when browser storage is unavailable.
      }
    }
  }, [question, rememberInTab, showBankControls]);

  function startQuestion(next: ExplainQuestion, category: QuestionCategory | 'all'): void {
    setSelectedCategory(category);
    setQuestion(next);
    setSession(previous => previous + 1);
  }

  function shuffle(category: QuestionCategory | 'all' = selectedCategory): void {
    startQuestion(pickRandomQuestion({ excludeId: question?.id, category }), category);
  }

  if (track === 'non-software') {
    return (
      <div>
        {showBankControls && (
          <div className={styles.lesson} style={{ marginBottom: '1rem', paddingBlock: '0.85rem' }} role="group" aria-label="Track selector">
            <div className={styles.bankActions}>
              <button
                type="button"
                className={styles.shuffleBtn}
                onClick={() => setTrack('software')}
              >
                Software concurrency ({QUESTION_BANK.length})
              </button>
              <button
                type="button"
                className={styles.shuffleBtn}
                aria-pressed="true"
                onClick={() => setTrack('non-software')}
              >
                Accounts &amp; Ops · No SQL (2)
              </button>
            </div>
          </div>
        )}
        <NonSoftwareExplainTwice />
      </div>
    );
  }

  if (!question) {
    return (
      <article className={styles.lesson} aria-busy="true" aria-live="polite">
        <div className={styles.loaderCard}>
          <div className={styles.loaderRingWrap}>
            <svg viewBox="0 0 120 120" className={styles.loaderRing} fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
              {LOADER_SEGMENTS.map((seg, idx) => (
                <path key={idx} d={seg.d} stroke={seg.stroke} strokeWidth="4" strokeLinecap="round" />
              ))}
            </svg>
            <span className={styles.loaderDot} aria-hidden="true" />
          </div>
          <div>
            <h3>Selecting a randomized scenario…</h3>
            <p className={styles.muted}>Pulling from the {QUESTION_BANK.length}-question concurrency bank</p>
          </div>
        </div>
      </article>
    );
  }

  return (
    <LessonSession
      key={`${question.id}-${session}`}
      question={question}
      selectedCategory={selectedCategory}
      showBankControls={showBankControls}
      onCategoryChange={shuffle}
      onShuffle={() => shuffle()}
      onWalkthrough={() => startQuestion(DEFAULT_QUESTION, 'all')}
      onReset={() => startQuestion(question, selectedCategory)}
      onSwitchToNonSoftware={() => setTrack('non-software')}
      focusOnStart={session > 0}
    />
  );
}

interface LessonSessionProps {
  readonly question: ExplainQuestion;
  readonly selectedCategory: QuestionCategory | 'all';
  readonly showBankControls: boolean;
  readonly onCategoryChange: (category: QuestionCategory | 'all') => void;
  readonly onShuffle: () => void;
  readonly onWalkthrough: () => void;
  readonly onSwitchToNonSoftware: () => void;
  readonly focusOnStart: boolean;
  readonly onReset: () => void;
}

function LessonSession({
  question,
  selectedCategory,
  showBankControls,
  onCategoryChange,
  onShuffle,
  onWalkthrough,
  onSwitchToNonSoftware,
  focusOnStart,
  onReset,
}: LessonSessionProps): React.JSX.Element {
  const id = useId();
  const [draft, setDraft] = useState<Response>(initialResponse);
  const [committed, setCommitted] = useState<Response | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repairActive, setRepairActive] = useState(false);
  const [transferStarted, setTransferStarted] = useState<boolean>(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const feedbackRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnStart) titleRef.current?.focus();
  }, [focusOnStart]);
  const attempt = createAttemptForQuestion(question);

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

  if (transferStarted && committed) {
    return (
      <LibraryTransfer
        question={question}
        firstAnswer={committed}
        onReset={onReset}
        onNextRandom={showBankControls ? onShuffle : undefined}
      />
    );
  }

  return (
    <article className={styles.lesson} aria-labelledby={`${id}-title`}>
      {showBankControls && (
        <div className={styles.bankToolbar} role="group" aria-label="Question bank controls">
          <div className={styles.bankMeta}>
            <span className={styles.bankCounter}>Q{question.number} / {QUESTION_BANK.length}</span>
            <span>{question.category}</span>
          </div>
          <div className={styles.bankActions}>
            <select
              aria-label="Filter scenario category"
              className={styles.bankSelect}
              value={selectedCategory}
              onChange={(event) => onCategoryChange(event.target.value as QuestionCategory | 'all')}
            >
              <option value="all">All categories ({QUESTION_BANK.length})</option>
              {QUESTION_CATEGORIES.map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
            <button type="button" className={styles.shuffleBtn} onClick={onShuffle}>
              Shuffle question
            </button>
            <button type="button" className={styles.shuffleBtn} onClick={onWalkthrough}>
              Last-seat walkthrough
            </button>
            <button type="button" className={styles.shuffleBtn} onClick={onSwitchToNonSoftware}>
              Accounts &amp; Ops · No SQL
            </button>
          </div>
          <small className={styles.muted}>For the video example, choose Last-seat walkthrough. Switching questions clears your answers.</small>
        </div>
      )}

      <ol className={styles.stepper} aria-label="Lesson progress">
        <li className={`${styles.stepItem} ${committed ? styles.stepItemDone : styles.stepItemActive}`}>
          <span className={styles.stepNum}>01</span> Predict
        </li>
        <li className={`${styles.stepItem} ${repairActive ? styles.stepItemDone : committed ? styles.stepItemActive : ''}`}>
          <span className={styles.stepNum}>02</span> Replay
        </li>
        <li className={`${styles.stepItem} ${repairActive ? styles.stepItemActive : ''}`}><span className={styles.stepNum}>03</span> Repair</li>
        <li className={styles.stepItem}><span className={styles.stepNum}>04</span> Transfer</li>
      </ol>

      <header>
        <p className={styles.eyebrow}>Explain it twice · 01 / Predict</p>
        <h2 ref={titleRef} tabIndex={-1} id={`${id}-title`} className={styles.title}>{question.title}</h2>
        <p>{question.prompt}</p>
      </header>

      <aside className={styles.quote} aria-label="Fictional interview answer">
        <p className={styles.eyebrow}>Fictional interview answer</p>
        <blockquote>{question.interviewQuote}</blockquote>
      </aside>

      <section aria-labelledby={`${id}-rules`}>
        <h2 id={`${id}-rules`}>The rule each user follows</h2>
        <p>{question.ruleSummary}</p>
        {question !== DEFAULT_QUESTION && <p className={styles.muted}>A and B represent the two requests. A confirmation means the request gets approval to proceed.</p>}
        <div className={styles.lanes}>
          {attempt.scenario.requests.map(request => (
            <section className={styles.card} key={request.actorId} aria-label={`User ${request.actorId}`}>
              <h3>User {request.actorId}</h3>
              <ol>
                <li>Read the count and remember it</li>
                <li>If saved count is positive, write saved minus one and confirm</li>
              </ol>
            </section>
          ))}
        </div>
        <p className={styles.order}>Execution order: A reads → B reads → A writes → B writes</p>
      </section>

      <form onSubmit={commit} noValidate aria-label="First prediction">
        <fieldset disabled={committed !== null} className={styles.fields}>
          <legend>Your prediction</legend>
          <div className={styles.lanes}>
            <label htmlFor={`${id}-count`}>{question.countLabel}
              <input id={`${id}-count`} name="finalCount" type="number" step="1" value={draft.remaining}
                onChange={event => update('remaining', event.target.value)} />
            </label>
            <label htmlFor={`${id}-recipients`}>Who receives confirmation?
              <select id={`${id}-recipients`} name="recipients" value={draft.recipients}
                onChange={event => update('recipients', event.target.value as Recipients)}>
                <option value="">Choose an outcome</option>
                <option value="neither">Neither user</option>
                <option value="A">Only A</option>
                <option value="B">Only B</option>
                <option value="both">A and B</option>
              </select>
            </label>
          </div>
          <label htmlFor={`${id}-explanation`}>Why do you expect that outcome?
            <textarea id={`${id}-explanation`} name="explanation" rows={3} value={draft.explanation}
              onChange={event => update('explanation', event.target.value)} />
          </label>
          <label className={styles.check} htmlFor={`${id}-unsure`}>
            <input id={`${id}-unsure`} name="unsure" type="checkbox" checked={draft.unsure}
              onChange={event => update('unsure', event.target.checked)} />
            <span>I’m unsure</span>
          </label>
          {draft.unsure && (
            <label htmlFor={`${id}-unclear`}>What is unclear?
              <textarea id={`${id}-unclear`} name="unclear" rows={2} value={draft.unclear}
                onChange={event => update('unclear', event.target.value)} />
            </label>
          )}
          <label htmlFor={`${id}-confidence`}>Confidence (optional)
            <select id={`${id}-confidence`} name="confidence" value={draft.confidence}
              onChange={event => update('confidence', event.target.value as Confidence)}>
              <option value="">Prefer not to say</option>
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </label>
          <p className={styles.muted}>In memory only. Refreshing clears this response. No AI grading.</p>
          {error && <p ref={errorRef} role="alert" tabIndex={-1} className={styles.error}>{error}</p>}
          <button type="submit">{committed ? 'First response frozen' : 'Commit first response'}</button>
        </fieldset>
      </form>

      {committed && result && (
        <section ref={feedbackRef} tabIndex={-1} className={styles.feedback} aria-labelledby={`${id}-outcome`}>
          <p className={styles.eyebrow}>Model outcome · First response stays frozen</p>
          <h2 id={`${id}-outcome`}>{result.state.remaining} {question.resourcePlural} left. Confirmation: {confirmedActors.join(' and ') || 'neither'}.</h2>
          {committed.unsure ? (
            <p>You marked uncertainty. Your question is kept: “{committed.unclear}”. Both users saved 1 before either wrote, so both wrote 0 and received confirmation.</p>
          ) : (
            <>
              <p>{Number(committed.remaining) === result.state.remaining
                ? 'Your final count matches the model.'
                : `You predicted ${committed.remaining} for the final count; the model ends at ${result.state.remaining}.`}</p>
              <p>{committed.recipients === actualRecipients
                ? 'Your confirmation prediction matches the model.'
                : 'Your confirmation prediction differs. Both users received confirmation from the same saved read.'}</p>
              {Number(committed.remaining) === -1 && (
                <p>You predicted −1. Each write used its saved value of 1, not the current count, so both wrote 0. Writing zero twice still leaves two promises for one {question.resourceSingular}.</p>
              )}
              {Number(committed.remaining) === 0 && committed.recipients !== 'both' && (
                <p>The final count alone hides the extra promise. The inventory never went negative, yet both A and B were confirmed.</p>
              )}
            </>
          )}
          {result.warning && <p className={styles.error}><span aria-hidden="true">⚠ </span>Capacity violated: {result.warning.message}</p>}
        </section>
      )}
      {committed && result && (
        <SeatReplay
          onRepairFocusChange={setRepairActive}
          question={question}
          predictedRemaining={committed.unsure ? null : Number(committed.remaining)}
          predictedRecipients={committed.unsure ? null : committed.recipients === 'both' ? ['A', 'B'] : committed.recipients === 'neither' ? [] : [committed.recipients]}
        />
      )}
      {committed && (
        <div className={styles.controls}>
          <button type="button" onClick={() => setTransferStarted(true)}>
            {question.id === 'last-seat' ? 'Try the library problem independently' : 'Try the transfer problem independently'}
          </button>
          <button type="button" onClick={onReset}>Reset lesson</button>
          {showBankControls && <button type="button" onClick={onShuffle}>Shuffle another question</button>}
        </div>
      )}
    </article>
  );
}
