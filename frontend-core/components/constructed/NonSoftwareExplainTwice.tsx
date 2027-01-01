'use client';

import React, { useId, useRef, useState, type FormEvent } from 'react';
import {
  NON_SOFTWARE_REFUND_TRANSFER_SCENARIO,
  NON_SOFTWARE_REIMBURSEMENT_SCENARIO,
  createNonSoftwareAssessment,
  evaluateRule,
  type DeduplicationRuleId,
  type NonSoftwareScenario,
  type PayoutDecision,
  type ReferenceRecord,
} from '../../lib/constructed/non-software-track';
import styles from './ExplainItTwice.module.css';

interface PredictionDraft {
  readonly duplicateDecision: PayoutDecision | '';
  readonly decoyDecision: PayoutDecision | '';
  readonly explanation: string;
  readonly unsure: boolean;
  readonly unclear: string;
}

interface TransferDraft {
  readonly duplicateDecision: PayoutDecision | '';
  readonly decoyDecision: PayoutDecision | '';
  readonly ruleId: DeduplicationRuleId | '';
  readonly explanation: string;
}

const INITIAL_PREDICTION: PredictionDraft = {
  duplicateDecision: '',
  decoyDecision: '',
  explanation: '',
  unsure: false,
  unclear: '',
};

const INITIAL_TRANSFER: TransferDraft = {
  duplicateDecision: '',
  decoyDecision: '',
  ruleId: '',
  explanation: '',
};

function RecordSummary({ title, record }: { readonly title: string; readonly record: ReferenceRecord }): React.JSX.Element {
  return (
    <section className={styles.card} aria-label={title}>
      <h3>{title}</h3>
      <dl className={styles.answerText}>
        <dt>Reference</dt>
        <dd>{record.secondaryId ? `${record.referenceId} · ${record.secondaryId}` : record.referenceId}</dd>
        <dt>Person</dt>
        <dd>{record.person}</dd>
        <dt>Amount &amp; date</dt>
        <dd>{record.amountLabel} · {record.dateLabel}</dd>
        <dt>Item</dt>
        <dd>{record.description}</dd>
        <dt>Note</dt>
        <dd>{record.note}</dd>
      </dl>
    </section>
  );
}

function decisionLabel(decision: PayoutDecision): string {
  return decision === 'approve' ? 'Approve payout' : 'Hold as repeat';
}

function feedbackLine(
  label: string,
  chosen: PayoutDecision,
  expected: PayoutDecision,
  whyExpected: string,
): string {
  if (chosen === expected) {
    return `${label}: matches the desk rule (${decisionLabel(expected)}). ${whyExpected}`;
  }
  return `${label}: you chose ${decisionLabel(chosen)}, whereas the desk rule requires ${decisionLabel(expected)}. ${whyExpected}`;
}

interface NonSoftwareExplainTwiceProps {
  readonly onReset?: () => void;
}

export default function NonSoftwareExplainTwice({ onReset }: NonSoftwareExplainTwiceProps): React.JSX.Element {
  const id = useId();
  const primary: NonSoftwareScenario = NON_SOFTWARE_REIMBURSEMENT_SCENARIO;
  const transferScenario: NonSoftwareScenario = NON_SOFTWARE_REFUND_TRANSFER_SCENARIO;

  const [predictionDraft, setPredictionDraft] = useState<PredictionDraft>(INITIAL_PREDICTION);
  const [committedPrediction, setCommittedPrediction] = useState<PredictionDraft | null>(null);
  const [predictionError, setPredictionError] = useState<string | null>(null);

  const [selectedRuleId, setSelectedRuleId] = useState<DeduplicationRuleId>('amount-and-date');
  const [transferStarted, setTransferStarted] = useState(false);

  const [transferDraft, setTransferDraft] = useState<TransferDraft>(INITIAL_TRANSFER);
  const [committedTransfer, setCommittedTransfer] = useState<TransferDraft | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);
  const [selfRatingValue, setSelfRatingValue] = useState<0 | 1 | 2 | 3 | 4 | null>(null);

  const predictionErrorRef = useRef<HTMLParagraphElement>(null);
  const predictionFeedbackRef = useRef<HTMLElement>(null);
  const transferErrorRef = useRef<HTMLParagraphElement>(null);
  const transferSummaryRef = useRef<HTMLElement>(null);

  const ruleEval = evaluateRule(primary, selectedRuleId);

  const transferAssessment = committedTransfer
    ? createNonSoftwareAssessment(
        transferScenario,
        {
          duplicateDecision: committedTransfer.duplicateDecision,
          decoyDecision: committedTransfer.decoyDecision,
          ruleId: committedTransfer.ruleId,
        },
        committedTransfer.explanation,
        selfRatingValue,
      )
    : null;

  function commitPrediction(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (committedPrediction) return;

    const message = predictionDraft.unsure
      ? (!predictionDraft.unclear.trim()
          ? 'Say what feels unclear before continuing. Your other choices are kept.'
          : null)
      : (!predictionDraft.duplicateDecision || !predictionDraft.decoyDecision
          ? 'Choose a decision for both Claim 1 and Claim 2 before committing. Your draft is kept.'
          : null);

    setPredictionError(message);
    if (message) {
      requestAnimationFrame(() => predictionErrorRef.current?.focus());
      return;
    }

    setCommittedPrediction({ ...predictionDraft });
    requestAnimationFrame(() => predictionFeedbackRef.current?.focus());
  }

  function commitTransfer(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (committedTransfer) return;

    if (!transferDraft.duplicateDecision || !transferDraft.decoyDecision || !transferDraft.ruleId) {
      setTransferError('Select decisions for Request 1, Request 2, and the best desk rule. Your draft is kept.');
      requestAnimationFrame(() => transferErrorRef.current?.focus());
      return;
    }

    setTransferError(null);
    setCommittedTransfer({ ...transferDraft });
    requestAnimationFrame(() => transferSummaryRef.current?.focus());
  }

  function resetAll(): void {
    setPredictionDraft(INITIAL_PREDICTION);
    setCommittedPrediction(null);
    setPredictionError(null);
    setSelectedRuleId('amount-and-date');
    setTransferStarted(false);
    setTransferDraft(INITIAL_TRANSFER);
    setCommittedTransfer(null);
    setTransferError(null);
    setSelfRatingValue(null);
    onReset?.();
  }

  if (transferStarted) {
    return (
      <article className={styles.lesson} aria-labelledby={`${id}-transfer-title`}>
        <ol className={styles.stepper} aria-label="Lesson progress">
          <li className={`${styles.stepItem} ${styles.stepItemDone}`}><span className={styles.stepNum}>01</span> Predict</li>
          <li className={`${styles.stepItem} ${styles.stepItemDone}`}><span className={styles.stepNum}>02</span> Test rules</li>
          <li className={`${styles.stepItem} ${styles.stepItemActive}`}><span className={styles.stepNum}>03</span> Transfer</li>
          <li className={`${styles.stepItem} ${committedTransfer ? styles.stepItemActive : ''}`}><span className={styles.stepNum}>04</span> Summary</li>
        </ol>

        <header>
          <p className={styles.eyebrow}>{transferScenario.domainLabel} · Transfer</p>
          <h2 id={`${id}-transfer-title`} className={styles.title}>{transferScenario.title}</h2>
          <p>{transferScenario.prompt}</p>
        </header>

        <RecordSummary title={transferScenario.existingLabel} record={transferScenario.existingRecord} />
        <div className={styles.lanes}>
          <RecordSummary title={transferScenario.duplicateCase.label} record={transferScenario.duplicateCase.record} />
          <RecordSummary title={transferScenario.decoyCase.label} record={transferScenario.decoyCase.record} />
        </div>

        <form onSubmit={commitTransfer} noValidate aria-label="Transfer structured choices">
          <fieldset className={styles.fields} disabled={committedTransfer !== null}>
            <legend>Your independent refund decisions</legend>
            <div className={styles.lanes}>
              <label htmlFor={`${id}-tr-dup`}>Decision for {transferScenario.duplicateCase.label} ({transferScenario.duplicateCase.record.referenceId})
                <select
                  id={`${id}-tr-dup`}
                  value={transferDraft.duplicateDecision}
                  onChange={(event) => setTransferDraft((prev) => ({
                    ...prev,
                    duplicateDecision: event.target.value as PayoutDecision | '',
                  }))}
                >
                  <option value="">Choose decision</option>
                  <option value="approve">Approve payout</option>
                  <option value="hold">Hold as repeat</option>
                </select>
              </label>
              <label htmlFor={`${id}-tr-decoy`}>Decision for {transferScenario.decoyCase.label} ({transferScenario.decoyCase.record.referenceId})
                <select
                  id={`${id}-tr-decoy`}
                  value={transferDraft.decoyDecision}
                  onChange={(event) => setTransferDraft((prev) => ({
                    ...prev,
                    decoyDecision: event.target.value as PayoutDecision | '',
                  }))}
                >
                  <option value="">Choose decision</option>
                  <option value="approve">Approve payout</option>
                  <option value="hold">Hold as repeat</option>
                </select>
              </label>
            </div>
            <label htmlFor={`${id}-tr-rule`}>Which desk rule stops the repeat refund without blocking a valid equal-amount return?
              <select
                id={`${id}-tr-rule`}
                value={transferDraft.ruleId}
                onChange={(event) => setTransferDraft((prev) => ({
                  ...prev,
                  ruleId: event.target.value as DeduplicationRuleId | '',
                }))}
              >
                <option value="">Choose a rule</option>
                {transferScenario.rules.map((rule) => (
                  <option key={rule.id} value={rule.id}>{rule.label}</option>
                ))}
              </select>
            </label>
            <label htmlFor={`${id}-tr-note`}>Optional written reasoning (stays unreviewed without a human scorer)
              <textarea
                id={`${id}-tr-note`}
                rows={3}
                value={transferDraft.explanation}
                onChange={(event) => setTransferDraft((prev) => ({
                  ...prev,
                  explanation: event.target.value,
                }))}
              />
            </label>
            <p className={styles.muted}>In memory only. No automated grading is applied to free-text answers.</p>
            {transferError && (
              <p ref={transferErrorRef} role="alert" tabIndex={-1} className={styles.error}>
                {transferError}
              </p>
            )}
            <button type="submit">
              {committedTransfer ? 'Transfer choices locked' : 'Check transfer choices'}
            </button>
          </fieldset>
        </form>

        {committedTransfer && transferAssessment && (
          <section ref={transferSummaryRef} tabIndex={-1} className={styles.feedback} aria-labelledby={`${id}-summary-heading`}>
            <p className={styles.eyebrow}>Deterministic check · Self-rating kept separate</p>
            <h2 id={`${id}-summary-heading`}>Observed transfer vs self-rating</h2>

            <div className={styles.lanes}>
              <section className={styles.card} aria-label="Observed transfer result">
                <h3>Observed transfer (structured choices)</h3>
                <p>
                  Score: {transferAssessment.observed_transfer.correctCount} / {transferAssessment.observed_transfer.totalChecks}
                </p>
                <ul>
                  <li>
                    {feedbackLine(
                      transferScenario.duplicateCase.label,
                      committedTransfer.duplicateDecision as PayoutDecision,
                      transferScenario.duplicateCase.expectedDecision,
                      transferScenario.duplicateCase.whyExpected,
                    )}
                  </li>
                  <li>
                    {feedbackLine(
                      transferScenario.decoyCase.label,
                      committedTransfer.decoyDecision as PayoutDecision,
                      transferScenario.decoyCase.expectedDecision,
                      transferScenario.decoyCase.whyExpected,
                    )}
                  </li>
                  <li>
                    Rule choice: {transferAssessment.observed_transfer.ruleChoiceCorrect
                      ? 'Correct — one refund per unique return reference stops repeats and pays valid equal-amount returns.'
                      : 'Incorrect — only checking the unique return reference stops repeat RET-201 without blocking valid return RET-202.'}
                  </li>
                </ul>
                <p className={styles.muted}>
                  Source: deterministic check on structured choices only. Never merged with self-rating.
                </p>
              </section>

              <section className={styles.card} aria-label="Learner self-rating">
                <h3>Self-rating (learner self-report)</h3>
                <label htmlFor={`${id}-self-rating`}>How confident are you that you could apply this rule on a new desk case?
                  <select
                    id={`${id}-self-rating`}
                    value={selfRatingValue === null ? '' : String(selfRatingValue)}
                    onChange={(event) => {
                      const raw = event.target.value;
                      if (raw === '') setSelfRatingValue(null);
                      else setSelfRatingValue(Number(raw) as 0 | 1 | 2 | 3 | 4);
                    }}
                  >
                    <option value="">Unrated</option>
                    <option value="0">0 · Not clear yet</option>
                    <option value="1">1 · Needs guided help</option>
                    <option value="2">2 · Partly clear</option>
                    <option value="3">3 · Mostly clear</option>
                    <option value="4">4 · Ready to explain independently</option>
                  </select>
                </label>
                <p className={styles.muted}>
                  Self-rating status: {transferAssessment.self_rating.status === 'rated'
                    ? `${transferAssessment.self_rating.value} / 4 (self-reported)`
                    : 'Unrated'}. Stored separately from observed transfer.
                </p>
                <p className={styles.muted}>
                  Free-text status: {transferAssessment.free_text_status === 'unreviewed'
                    ? 'Unreviewed — free-text reasoning requires a human scorer and is not auto-graded.'
                    : 'Empty — no written reasoning provided.'}
                </p>
              </section>
            </div>
          </section>
        )}

        <div className={styles.controls}>
          <button type="button" onClick={resetAll}>Restart accounts &amp; ops track</button>
        </div>
      </article>
    );
  }

  return (
    <article className={styles.lesson} aria-labelledby={`${id}-title`}>
      <ol className={styles.stepper} aria-label="Lesson progress">
        <li className={`${styles.stepItem} ${committedPrediction ? styles.stepItemDone : styles.stepItemActive}`}>
          <span className={styles.stepNum}>01</span> Predict
        </li>
        <li className={`${styles.stepItem} ${committedPrediction ? styles.stepItemActive : ''}`}>
          <span className={styles.stepNum}>02</span> Test rules
        </li>
        <li className={styles.stepItem}><span className={styles.stepNum}>03</span> Transfer</li>
        <li className={styles.stepItem}><span className={styles.stepNum}>04</span> Summary</li>
      </ol>

      <header>
        <p className={styles.eyebrow}>{primary.domainLabel} · Plain language · No coding needed</p>
        <h2 id={`${id}-title`} className={styles.title}>{primary.title}</h2>
        <p>{primary.prompt}</p>
      </header>

      <RecordSummary title={primary.existingLabel} record={primary.existingRecord} />
      <div className={styles.lanes}>
        <RecordSummary title={primary.duplicateCase.label} record={primary.duplicateCase.record} />
        <RecordSummary title={primary.decoyCase.label} record={primary.decoyCase.record} />
      </div>

      <form onSubmit={commitPrediction} noValidate aria-label="Reimbursement prediction">
        <fieldset className={styles.fields} disabled={committedPrediction !== null}>
          <legend>Your prediction for both claims</legend>
          <div className={styles.lanes}>
            <label htmlFor={`${id}-dup`}>Decision for {primary.duplicateCase.label} ({primary.duplicateCase.record.referenceId})
              <select
                id={`${id}-dup`}
                value={predictionDraft.duplicateDecision}
                onChange={(event) => setPredictionDraft((prev) => ({
                  ...prev,
                  duplicateDecision: event.target.value as PayoutDecision | '',
                }))}
              >
                <option value="">Choose decision</option>
                <option value="approve">Approve payout</option>
                <option value="hold">Hold as repeat</option>
              </select>
            </label>
            <label htmlFor={`${id}-decoy`}>Decision for {primary.decoyCase.label} ({primary.decoyCase.record.referenceId})
              <select
                id={`${id}-decoy`}
                value={predictionDraft.decoyDecision}
                onChange={(event) => setPredictionDraft((prev) => ({
                  ...prev,
                  decoyDecision: event.target.value as PayoutDecision | '',
                }))}
              >
                <option value="">Choose decision</option>
                <option value="approve">Approve payout</option>
                <option value="hold">Hold as repeat</option>
              </select>
            </label>
          </div>
          <label htmlFor={`${id}-explanation`}>Optional plain-language reasoning (unreviewed without a human scorer)
            <textarea
              id={`${id}-explanation`}
              rows={3}
              value={predictionDraft.explanation}
              onChange={(event) => setPredictionDraft((prev) => ({ ...prev, explanation: event.target.value }))}
            />
          </label>
          <label className={styles.check} htmlFor={`${id}-unsure`}>
            <input
              id={`${id}-unsure`}
              type="checkbox"
              checked={predictionDraft.unsure}
              onChange={(event) => setPredictionDraft((prev) => ({ ...prev, unsure: event.target.checked }))}
            />
            <span>I’m unsure</span>
          </label>
          {predictionDraft.unsure && (
            <label htmlFor={`${id}-unclear`}>What feels unclear?
              <textarea
                id={`${id}-unclear`}
                rows={2}
                value={predictionDraft.unclear}
                onChange={(event) => setPredictionDraft((prev) => ({ ...prev, unclear: event.target.value }))}
              />
            </label>
          )}
          <p className={styles.muted}>In memory only. No AI grading.</p>
          {predictionError && (
            <p ref={predictionErrorRef} role="alert" tabIndex={-1} className={styles.error}>
              {predictionError}
            </p>
          )}
          <button type="submit">
            {committedPrediction ? 'First prediction locked' : 'Commit prediction'}
          </button>
        </fieldset>
      </form>

      {committedPrediction && (
        <>
          <section ref={predictionFeedbackRef} tabIndex={-1} className={styles.feedback} aria-labelledby={`${id}-outcome`}>
            <p className={styles.eyebrow}>Deterministic feedback · First response stays frozen</p>
            <h2 id={`${id}-outcome`}>True duplicate vs equal-amount decoy</h2>
            {committedPrediction.unsure ? (
              <p>
                You marked uncertainty (“{committedPrediction.unclear}”). Compare the receipt references:
                Claim 1 repeats RCP-408 and must be held; Claim 2 carries a new receipt RCP-409 and must be paid.
              </p>
            ) : (
              <ul>
                <li>
                  {feedbackLine(
                    primary.duplicateCase.label,
                    committedPrediction.duplicateDecision as PayoutDecision,
                    primary.duplicateCase.expectedDecision,
                    primary.duplicateCase.whyExpected,
                  )}
                </li>
                <li>
                  {feedbackLine(
                    primary.decoyCase.label,
                    committedPrediction.decoyDecision as PayoutDecision,
                    primary.decoyCase.expectedDecision,
                    primary.decoyCase.whyExpected,
                  )}
                </li>
              </ul>
            )}
            <p className={styles.muted}>
              Free-text status: {committedPrediction.explanation.trim().length > 0
                ? 'Unreviewed — written explanations are not auto-scored without a human reviewer.'
                : 'Empty — no written explanation provided.'}
            </p>
          </section>

          <section aria-labelledby={`${id}-rules-heading`}>
            <h2 id={`${id}-rules-heading`}>Test each desk rule on both claims</h2>
            <p className={styles.muted}>
              Switch between rules to see the tradeoff between catching true repeats and avoiding false holds.
            </p>
            <div className={styles.controls} role="group" aria-label="Choose a deduplication rule to test">
              {primary.rules.map((rule) => (
                <button
                  key={rule.id}
                  type="button"
                  aria-pressed={selectedRuleId === rule.id}
                  onClick={() => setSelectedRuleId(rule.id)}
                >
                  {rule.label}
                </button>
              ))}
            </div>
            <div className={styles.card}>
              <h3>{ruleEval.rule.label}</h3>
              <p className={styles.muted}>{ruleEval.rule.description}</p>
              <ul>
                <li>
                  <strong>{primary.duplicateCase.label} (true duplicate):</strong>{' '}
                  {decisionLabel(ruleEval.duplicate.decision)} — {ruleEval.duplicate.outcomeText}
                </li>
                <li>
                  <strong>{primary.decoyCase.label} (equal-amount decoy):</strong>{' '}
                  {decisionLabel(ruleEval.decoy.decision)} — {ruleEval.decoy.outcomeText}
                </li>
              </ul>
              <p className={ruleEval.protectsBoth ? undefined : styles.error}>
                {ruleEval.rule.tradeoffSummary}
              </p>
            </div>
          </section>

          <div className={styles.controls}>
            <button type="button" onClick={() => setTransferStarted(true)}>
              Try the customer refund transfer independently
            </button>
            <button type="button" onClick={resetAll}>Reset lesson</button>
          </div>
        </>
      )}
    </article>
  );
}
