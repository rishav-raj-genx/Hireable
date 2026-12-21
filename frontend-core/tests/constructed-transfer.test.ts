import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function predict(): void {
  fireEvent.change(screen.getByLabelText('Final seat count'), { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText('Who receives confirmation?'), { target: { value: 'A' } });
  fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: 'Private original answer: the transaction prevents a second confirmation.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commit first response' }));
}

function transfer(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Try the library problem independently' }));
}

function explain(): void {
  fireEvent.change(screen.getByLabelText('What can go wrong?'), { target: { value: 'Private library answer: both readers save one before either finishes, so two loans are promised for one copy.' } });
  fireEvent.change(screen.getByLabelText('What change protects borrowing?'), { target: { value: 'Check current availability and reserve atomically; confirm only a committed successful change.' } });
  fireEvent.change(screen.getByLabelText('What should each reader see?'), { target: { value: 'One receives confirmation and the other sees unavailable.' } });
}

function commit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Commit library explanation' }));
}

function markReview(name: string, scores: readonly string[]): void {
  const review = within(screen.getByRole('region', { name }));
  review.getAllByRole('combobox').forEach((select, index) => {
    fireEvent.change(select, { target: { value: scores[index] } });
  });
}

describe('independent library transfer and self-review', () => {
  it('completes wrong prediction → repair → independent transfer → self-review → reset', async () => {
    const { container } = render(React.createElement(ExplainItTwice));
    predict();
    for (let index = 0; index < 4; index += 1) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByRole('status')).toHaveTextContent('Capacity violated');
    fireEvent.click(screen.getByRole('radio', { name: 'Confirm only after a successful conditional update and commit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test chosen fix' }));
    fireEvent.click(screen.getByRole('button', { name: 'Try all six orders' }));
    expect(screen.getByText(/All six orders preserve capacity/)).toBeVisible();
    transfer();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'The library’s last physical copy' })).toHaveFocus());
    expect(container.textContent).not.toContain('Private original answer');
    expect(container.textContent).not.toContain('atomic');
    expect(container.textContent).not.toContain('Near miss');
    expect(screen.queryByRole('region', { name: 'Replay the requests' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Which fix protects the promise?' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Borrowing event log' })).toHaveTextContent('Noor checks the catalogue');
    expect(screen.queryByRole('button', { name: 'Print learning summary' })).toBeNull();
    explain();
    commit();
    const original = screen.getByRole('region', { name: 'Seat explanation review' });
    expect(original).toHaveTextContent('Private original answer');
    expect(screen.getByRole('region', { name: 'Library explanation review' })).toHaveTextContent('Private library answer');
    expect(screen.getByLabelText('What can go wrong?')).toBeDisabled();
    const marks = screen.getAllByRole('combobox');
    expect(marks).toHaveLength(8);
    marks.forEach(mark => expect(mark).toHaveValue(''));
    expect(within(original).getAllByText(/Example:/)).toHaveLength(4);
    expect(within(original).getAllByText(/Near miss:/)).toHaveLength(4);
    markReview('Seat explanation review', ['0', '0', '0', '0']);
    markReview('Library explanation review', ['1', '0', '1', '']);
    expect(screen.queryByRole('region', { name: 'Completed review totals' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Print learning summary' })).toBeDisabled();
    markReview('Library explanation review', ['1', '0', '1', '1']);
    const totals = screen.getByRole('region', { name: 'Completed review totals' });
    expect(totals).toHaveTextContent('Seat explanation: 0 / 4. Library explanation: 3 / 4.');
    expect(totals).toHaveTextContent('Draw two requests reading the same count');
    // Reverting one mark to unscored must hide the totals again.
    markReview('Library explanation review', ['1', '', '1', '1']);
    expect(screen.queryByRole('region', { name: 'Completed review totals' })).toBeNull();
    markReview('Library explanation review', ['1', '0', '1', '1']);
    fireEvent.click(screen.getByRole('button', { name: 'Reset entire lesson' }));
    expect(screen.getByLabelText('Final seat count')).toHaveValue(null);
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Commit first response' })).toBeEnabled();
    expect(container.textContent).not.toContain('Private library answer');
    expect(container.textContent).not.toContain('Private original answer');
    expect(screen.queryByRole('heading', { name: 'The library’s last physical copy' })).toBeNull();
  });

  it('keeps drafts on empty commitment and preserves an optional retry explanation without hints', async () => {
    const { container } = render(React.createElement(ExplainItTwice));
    predict(); transfer();
    fireEvent.change(screen.getByLabelText('What can go wrong?'), { target: { value: 'My incomplete response.' } });
    commit();
    expect(screen.getByRole('alert')).toHaveTextContent('Answer all three');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.getByLabelText('What can go wrong?')).toHaveValue('My incomplete response.');
    expect(container.textContent).not.toContain('Private original answer');
    expect(container.textContent).not.toContain('Near miss');
    fireEvent.click(screen.getByText('Optional extension: a retry'));
    fireEvent.change(screen.getByLabelText(/If Noor retries/), { target: { value: 'A retry repeats one identity, unlike two readers competing.' } });
    explain(); commit();
    expect(screen.getByRole('region', { name: 'Library explanation review' })).toHaveTextContent('A retry repeats one identity');
    fireEvent.click(screen.getByText('Compare with the library model'));
    expect(screen.getByText(/The original rule leaves/)).toHaveTextContent('0 copies available and sends 2 loan confirmations');
    expect(screen.getByText(/The corrected rule leaves/)).toHaveTextContent('0 copies and sends 1 confirmation');
  });

  it('keeps retries separate and hides all earlier content while the next attempt is being written', () => {
    const { container } = render(React.createElement(ExplainItTwice));
    predict(); transfer(); explain(); commit();
    markReview('Seat explanation review', ['0', '0', '0', '0']);
    markReview('Library explanation review', ['1', '1', '1', '1']);
    fireEvent.click(screen.getByRole('button', { name: 'Start separate library attempt' }));
    expect(screen.getByText(/Separate practice attempt 2/)).toBeVisible();
    expect(screen.getByLabelText('What can go wrong?')).toHaveValue('');
    expect(container.textContent).not.toContain('Private original answer');
    expect(container.textContent).not.toContain('Private library answer');
    expect(container.textContent).not.toContain('Near miss');
    expect(container.querySelector('[aria-label="Printable learning summary"]')).toBeNull();
    explain(); commit();
    expect(screen.getByRole('region', { name: 'Earlier library attempts' })).toHaveTextContent('Library attempt 1: explanation saved; both self-reviews complete');
    screen.getAllByRole('combobox').forEach(mark => expect(mark).toHaveValue(''));
    expect(screen.queryByRole('region', { name: 'Completed review totals' })).toBeNull();
  });

  it('prints only a user-requested anonymous structured summary and never includes free-text answers', () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    const { container } = render(React.createElement(ExplainItTwice));
    predict(); transfer(); explain(); commit();
    expect(print).not.toHaveBeenCalled();
    expect(container.querySelector('[aria-label="Printable learning summary"]')).toBeNull();
    markReview('Seat explanation review', ['0', '0', '0', '0']);
    markReview('Library explanation review', ['1', '1', '1', '1']);
    const summary = container.querySelector('[aria-label="Printable learning summary"]');
    expect(summary).not.toBeNull();
    expect(summary?.textContent).toContain('Library explanation: 4 / 4');
    for (const privateText of ['Private original answer', 'Private library answer', 'Noor', 'Ishan', 'transcript']) {
      expect(summary?.textContent).not.toContain(privateText);
    }
    expect(summary).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Print learning summary' }));
    expect(print).toHaveBeenCalledTimes(1);
  });
});
