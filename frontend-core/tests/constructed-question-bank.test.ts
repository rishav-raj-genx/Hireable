import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { generateSchedules, replaySchedule } from '../lib/constructed/engine';
import {
  DEFAULT_QUESTION,
  QUESTION_BANK,
  QUESTION_CATEGORIES,
  createAttemptForQuestion,
  pickRandomQuestion,
} from '../lib/constructed/question-bank';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

function lessonTitleHeading(): HTMLElement {
  const el = document.querySelector<HTMLElement>('article h2[id$="-title"]');
  if (!el) throw new Error('Lesson title heading not found');
  return el;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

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
      expect(question.repairChoices[2].label).toMatch(/commit/i);
      for (const order of schedules) {
        const fixed = replaySchedule(attempt.scenario, order, order.length, 'conditional-confirm-success');
        expect(fixed.state.remaining).toBe(0);
        expect(fixed.state.confirmations).toHaveLength(1);
      }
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

  it('aligns SQL predicates and repair options with the scenario column', () => {
    for (const question of QUESTION_BANK) {
      const column = question.sqlSnippet.split(' ')[3];
      expect(question.sqlSnippet).toContain(`SET ${column} = ${column} - 1 WHERE id = $1 AND ${column} > 0 RETURNING id`);
      for (const text of [question.interviewQuote, ...question.repairChoices.map(option => option.label)]) {
        for (const match of Array.from(text.matchAll(/\b(\w+)\s*(?:[><]=?|=)\s*[01]\b/g))) {
          expect(match[1], question.id).toBe(column);
        }
      }
    }
  });

  it('excludes the previous tab question and stores only the public ID', () => {
    const props = { randomizeOnMount: true, showBankControls: true, rememberInTab: true };
    const first = render(React.createElement(ExplainItTwice, props));
    const title = lessonTitleHeading().textContent;
    const question = QUESTION_BANK.find(item => item.title === title);
    expect(question).toBeDefined();
    fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: 'Private draft' } });
    expect(Object.values(sessionStorage)).toEqual([question?.id]);
    first.unmount();
    render(React.createElement(ExplainItTwice, props));
    expect(lessonTitleHeading().textContent).not.toBe(title);
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('');
  });

  it('keeps the offline lesson usable with blocked storage', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    render(React.createElement(ExplainItTwice, { randomizeOnMount: true, showBankControls: true, rememberInTab: true }));
    const title = lessonTitleHeading().textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Shuffle question' }));
    expect(lessonTitleHeading().textContent).not.toBe(title);
  });

  it('clears drafts on category changes and returns to the recorded walkthrough', () => {
    render(React.createElement(ExplainItTwice, { showBankControls: true }));
    for (const category of QUESTION_CATEGORIES) {
      fireEvent.change(screen.getByLabelText('Filter scenario category'), { target: { value: category } });
      const title = lessonTitleHeading().textContent;
      fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: 'Private draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'Shuffle question' }));
      const next = lessonTitleHeading();
      expect(next.textContent).not.toBe(title);
      expect(QUESTION_BANK.find(item => item.title === next.textContent)?.category).toBe(category);
      expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('');
      expect(screen.queryByText(/Confirmation: A and B/)).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Last-seat walkthrough' }));
    expect(screen.getByLabelText('Filter scenario category')).toHaveValue('all');
    expect(screen.getByLabelText('Final seat count')).toBeVisible();
  });
});
