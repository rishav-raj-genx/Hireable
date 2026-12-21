import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { generateSchedules, replaySchedule } from '../lib/constructed/engine';
import {
  DEFAULT_QUESTION,
  QUESTION_BANK,
  QUESTION_CATEGORIES,
  createAttemptForQuestion,
  pickRandomQuestion,
} from '../lib/constructed/question-bank';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

afterEach(cleanup);

describe('Explain It Twice 50-question bank', () => {
  it('contains exactly 50 unique, well-formed scenarios across all categories', () => {
    expect(QUESTION_BANK).toHaveLength(50);

    const ids = new Set(QUESTION_BANK.map((q) => q.id));
    const numbers = QUESTION_BANK.map((q) => q.number);
    const titles = new Set(QUESTION_BANK.map((q) => q.title));
    const transferTitles = new Set(QUESTION_BANK.map((q) => q.transfer.title));

    expect(ids.size).toBe(50);
    expect(titles.size).toBe(50);
    expect(transferTitles.size).toBe(50);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, idx) => idx + 1));

    for (const category of QUESTION_CATEGORIES) {
      expect(QUESTION_BANK.some((q) => q.category === category)).toBe(true);
    }

    expect(DEFAULT_QUESTION.id).toBe('last-seat');
  });

  it('replays every single scenario deterministically (4/6 stale-write failures, 0/6 atomic-fix failures)', () => {
    for (const question of QUESTION_BANK) {
      expect(question.repairChoices.map((c) => c.policy)).toEqual([
        'refresh-display',
        'conditional-ignore-result',
        'conditional-confirm-success',
      ]);

      const attempt = createAttemptForQuestion(question);
      const schedules = generateSchedules(attempt.scenario);
      expect(schedules).toHaveLength(6);

      const staleFailures = schedules.filter((order) => replaySchedule(attempt.scenario, order).warning !== null).length;
      const fixedFailures = schedules.filter(
        (order) => replaySchedule(attempt.scenario, order, order.length, 'conditional-confirm-success').warning !== null
      ).length;

      expect(staleFailures).toBe(4);
      expect(fixedFailures).toBe(0);
    }
  });

  it('randomizes while excluding the current question and respecting category filters', () => {
    for (let i = 0; i < 20; i += 1) {
      const next = pickRandomQuestion({ excludeId: DEFAULT_QUESTION.id });
      expect(next.id).not.toBe(DEFAULT_QUESTION.id);
    }

    const fintechPick = pickRandomQuestion({ category: 'Fintech & Ledgers' });
    expect(fintechPick.category).toBe('Fintech & Ledgers');
  });

  it('renders question bank controls and progress stepper when showBankControls is enabled', () => {
    render(React.createElement(ExplainItTwice, { randomizeOnMount: true, showBankControls: true }));
    expect(screen.getByLabelText('Question bank controls')).toBeVisible();
    expect(screen.getByLabelText('Filter scenario category')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Shuffle question' })).toBeVisible();
    expect(screen.getByText(/Q\d+ \/ 50/)).toBeVisible();
  });
});
