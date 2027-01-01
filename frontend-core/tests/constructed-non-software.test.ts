import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  NON_SOFTWARE_REFUND_TRANSFER_SCENARIO,
  NON_SOFTWARE_REIMBURSEMENT_SCENARIO,
  NON_SOFTWARE_SCENARIOS,
  createNonSoftwareAssessment,
  evaluateObservedTransfer,
  evaluateRule,
} from '../lib/constructed/non-software-track';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

afterEach(() => {
  cleanup();
});

const SQL_JARGON_PATTERN =
  /\b(SELECT|UPDATE|INSERT|DELETE|WHERE|RETURNING|ROLLBACK|SQL|transactions?|atomic\s+conditional|database)\b/i;

function collectStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectStrings);
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(collectStrings);
  }
  return [];
}

describe('non-software Explain It Twice track (H-118 / #123)', () => {
  it('provides plain-language reimbursement and refund scenarios without SQL or database jargon', () => {
    expect(NON_SOFTWARE_SCENARIOS).toHaveLength(2);
    expect(NON_SOFTWARE_REIMBURSEMENT_SCENARIO.id).toBe('duplicate-reimbursement');
    expect(NON_SOFTWARE_REFUND_TRANSFER_SCENARIO.id).toBe('duplicate-refund');

    for (const scenario of NON_SOFTWARE_SCENARIOS) {
      // Same person, same amount, same date across existing, duplicate, and decoy.
      expect(scenario.duplicateCase.record.person).toBe(scenario.existingRecord.person);
      expect(scenario.decoyCase.record.person).toBe(scenario.existingRecord.person);
      expect(scenario.duplicateCase.record.amountLabel).toBe(scenario.existingRecord.amountLabel);
      expect(scenario.decoyCase.record.amountLabel).toBe(scenario.existingRecord.amountLabel);
      expect(scenario.duplicateCase.record.dateLabel).toBe(scenario.existingRecord.dateLabel);
      expect(scenario.decoyCase.record.dateLabel).toBe(scenario.existingRecord.dateLabel);

      // True duplicate shares reference ID; legitimate decoy has a distinct reference ID.
      expect(scenario.duplicateCase.record.referenceId).toBe(scenario.existingRecord.referenceId);
      expect(scenario.decoyCase.record.referenceId).not.toBe(scenario.existingRecord.referenceId);

      // Zero SQL or backend jargon anywhere in scenario copy.
      const strings = collectStrings(scenario);
      for (const text of strings) {
        expect(text, `Found SQL jargon in: ${text}`).not.toMatch(SQL_JARGON_PATTERN);
      }
    }
  });

  it('evaluates all three rules deterministically across both true duplicate and equal-amount decoy', () => {
    for (const scenario of NON_SOFTWARE_SCENARIOS) {
      const delay = evaluateRule(scenario, 'delay-or-note');
      expect(delay.duplicate.errorKind).toBe('double-payout');
      expect(delay.decoy.errorKind).toBe('none');
      expect(delay.protectsBoth).toBe(false);

      const amountDate = evaluateRule(scenario, 'amount-and-date');
      expect(amountDate.duplicate.errorKind).toBe('none');
      expect(amountDate.decoy.errorKind).toBe('false-positive');
      expect(amountDate.protectsBoth).toBe(false);

      const uniqueRef = evaluateRule(scenario, 'unique-reference');
      expect(uniqueRef.duplicate.errorKind).toBe('none');
      expect(uniqueRef.decoy.errorKind).toBe('none');
      expect(uniqueRef.protectsBoth).toBe(true);
    }
  });

  it('keeps observed_transfer strictly separate from self_rating and leaves free text unreviewed', () => {
    const emptyTransfer = evaluateObservedTransfer(NON_SOFTWARE_REFUND_TRANSFER_SCENARIO, {
      duplicateDecision: '',
      decoyDecision: 'approve',
      ruleId: 'unique-reference',
    });
    expect(emptyTransfer.status).toBe('not-attempted');
    expect(emptyTransfer.correctCount).toBeNull();

    const wrongChoice = createNonSoftwareAssessment(
      NON_SOFTWARE_REFUND_TRANSFER_SCENARIO,
      {
        duplicateDecision: 'hold',
        decoyDecision: 'hold',
        ruleId: 'amount-and-date',
      },
      'I thought matching amount and date was enough.',
      4,
    );

    // High self-rating (4/4) does not alter observed transfer accuracy (1/3).
    expect(wrongChoice.observed_transfer).toMatchObject({
      status: 'completed',
      duplicateDecisionCorrect: true,
      decoyDecisionCorrect: false,
      ruleChoiceCorrect: false,
      correctCount: 1,
      totalChecks: 3,
      source: 'deterministic-structured-choices',
    });
    expect(wrongChoice.self_rating).toEqual({
      status: 'rated',
      value: 4,
      source: 'learner-self-report',
    });
    expect(wrongChoice.free_text_status).toBe('unreviewed');

    const emptyNote = createNonSoftwareAssessment(
      NON_SOFTWARE_REFUND_TRANSFER_SCENARIO,
      {
        duplicateDecision: 'hold',
        decoyDecision: 'approve',
        ruleId: 'unique-reference',
      },
      '   ',
      null,
    );
    expect(emptyNote.observed_transfer.correctCount).toBe(3);
    expect(emptyNote.self_rating.status).toBe('unrated');
    expect(emptyNote.self_rating.value).toBeNull();
    expect(emptyNote.free_text_status).toBe('empty');
  });

  it('runs the full non-software UI flow from reimbursement prediction through refund transfer summary', () => {
    render(React.createElement(ExplainItTwice, { showBankControls: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Accounts & Ops · No SQL' }));

    expect(screen.getByRole('heading', { level: 2, name: 'Duplicate reimbursement vs legitimate second cab' })).toBeVisible();

    // Rejects missing structured choices without losing entered note.
    fireEvent.change(
      screen.getByLabelText('Optional plain-language reasoning (unreviewed without a human scorer)'),
      { target: { value: 'Checking receipt IDs.' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Commit prediction' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a decision for both Claim 1 and Claim 2');
    expect(
      screen.getByLabelText('Optional plain-language reasoning (unreviewed without a human scorer)'),
    ).toHaveValue('Checking receipt IDs.');

    // Commit valid structured prediction (true duplicate held, decoy wrongly held to inspect feedback).
    fireEvent.change(screen.getByLabelText('Decision for Claim 1 (RCP-408)'), { target: { value: 'hold' } });
    fireEvent.change(screen.getByLabelText('Decision for Claim 2 (RCP-409)'), { target: { value: 'hold' } });
    fireEvent.click(screen.getByRole('button', { name: 'Commit prediction' }));

    expect(screen.getByText(/Claim 1: matches the desk rule/)).toBeVisible();
    expect(screen.getByText(/Claim 2: you chose Hold as repeat, whereas the desk rule requires Approve payout/)).toBeVisible();
    expect(screen.getByText(/Unreviewed — written explanations are not auto-scored/)).toBeVisible();

    // Switch deduplication rules deterministically and verify tradeoff feedback.
    fireEvent.click(screen.getByRole('button', { name: 'Allow one payout per unique receipt reference' }));
    expect(screen.getByText(/Stops the duplicate without wrongly holding back a legitimate equal-amount claim/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Approve if the note differs or arrives later' }));
    expect(screen.getByText(/Pays receipt RCP-408 a second time/)).toBeVisible();

    // Advance to independent customer refund transfer scenario.
    fireEvent.click(screen.getByRole('button', { name: 'Try the customer refund transfer independently' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Duplicate customer refund vs second equal-amount return' })).toBeVisible();

    // Missing transfer fields fail safely with an alert.
    fireEvent.click(screen.getByRole('button', { name: 'Check transfer choices' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Select decisions for Request 1, Request 2, and the best desk rule.');

    // Submit structured choices + free-text reasoning; verify separate observed transfer vs self-rating.
    fireEvent.change(screen.getByLabelText('Decision for Request 1 (RET-201)'), { target: { value: 'hold' } });
    fireEvent.change(screen.getByLabelText('Decision for Request 2 (RET-202)'), { target: { value: 'approve' } });
    fireEvent.change(
      screen.getByLabelText('Which desk rule stops the repeat refund without blocking a valid equal-amount return?'),
      { target: { value: 'amount-and-date' } },
    );
    fireEvent.change(
      screen.getByLabelText('Optional written reasoning (stays unreviewed without a human scorer)'),
      { target: { value: 'RET-201 is a retry and RET-202 is a separate order.' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check transfer choices' }));

    expect(screen.getByText('Score: 2 / 3')).toBeVisible();
    expect(screen.getByText(/Self-rating status: Unrated/)).toBeVisible();
    expect(screen.getByText(/Free-text status: Unreviewed/)).toBeVisible();

    // Changing self-rating to 4/4 keeps observed transfer at 2 / 3.
    fireEvent.change(
      screen.getByLabelText('How confident are you that you could apply this rule on a new desk case?'),
      { target: { value: '4' } },
    );
    expect(screen.getByText('Score: 2 / 3')).toBeVisible();
    expect(screen.getByText(/Self-rating status: 4 \/ 4 \(self-reported\)/)).toBeVisible();

    // Switch back to the 50-scenario software track cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'Software concurrency (50)' }));
    expect(screen.getByLabelText('Question bank controls')).toBeVisible();
  });
});
