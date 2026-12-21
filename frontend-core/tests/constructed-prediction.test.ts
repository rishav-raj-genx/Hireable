import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

afterEach(cleanup);

function answer(count: string, recipient: string, explanation: string): void {
  fireEvent.change(screen.getByLabelText('Final seat count'), { target: { value: count } });
  fireEvent.change(screen.getByLabelText('Who receives confirmation?'), { target: { value: recipient } });
  fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: explanation } });
}

function commit(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Commit first response' }));
}

describe('prediction commitment', () => {
  it('does not mount the solution before a valid commitment; empty input preserves work and focuses recovery', async () => {
    const { container } = render(React.createElement(ExplainItTwice));
    expect(container.textContent).not.toContain('Writing zero twice');
    expect(screen.queryByRole('heading', { name: /seats left. Confirmation/ })).toBeNull();
    answer('', 'A', 'I expect the transaction to protect the seat.');
    commit();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a whole number');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('I expect the transaction to protect the seat.');
    expect(screen.getByLabelText('Who receives confirmation?')).toHaveValue('A');
    expect(container.textContent).not.toContain('Writing zero twice');
    fireEvent.change(screen.getByLabelText('Final seat count'), { target: { value: '0' } });
    commit();
    expect(screen.getByRole('heading', { name: '0 seats left. Confirmation: A and B.' })).toBeVisible();
    expect(screen.getByText('Your final count matches the model.')).toBeVisible();
    expect(screen.getByText(/final count alone hides the extra promise/)).toBeVisible();
    expect(screen.getByLabelText('Final seat count')).toBeDisabled();
    expect(screen.getByLabelText('Why do you expect that outcome?')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'First response frozen' })).toBeDisabled();
  });

  it.each(['remaining', 'recipients', 'explanation'])('requires %s without revealing or clearing other fields', field => {
    const { container } = render(React.createElement(ExplainItTwice));
    answer(field === 'remaining' ? '0.5' : '0', field === 'recipients' ? '' : 'both', field === 'explanation' ? '  ' : 'Saved reads.');
    commit();
    expect(screen.getByRole('alert')).toBeVisible();
    expect(container.textContent).not.toContain('Writing zero twice');
    expect(screen.getByRole('button', { name: 'Commit first response' })).toBeEnabled();
  });

  it('targets a negative-count misconception without evaluating explanation keywords', () => {
    render(React.createElement(ExplainItTwice));
    answer('-1', 'both', 'arbitrary prose');
    commit();
    expect(screen.getByText(/You predicted −1/)).toBeVisible();
    expect(screen.getByText(/Your confirmation prediction matches/)).toBeVisible();
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('arbitrary prose');
  });

  it('accepts an uncertainty response, retains the draft across toggles, and freezes uncertainty', () => {
    render(React.createElement(ExplainItTwice));
    answer('0', 'B', 'A draft I want to keep.');
    fireEvent.click(screen.getByLabelText('I’m unsure'));
    commit();
    expect(screen.getByRole('alert')).toHaveTextContent('Say what is unclear');
    fireEvent.change(screen.getByLabelText('What is unclear?'), { target: { value: 'Do writes remember the read?' } });
    fireEvent.click(screen.getByLabelText('I’m unsure'));
    fireEvent.click(screen.getByLabelText('I’m unsure'));
    expect(screen.getByLabelText('What is unclear?')).toHaveValue('Do writes remember the read?');
    commit();
    expect(screen.getByText(/You marked uncertainty/)).toHaveTextContent('Do writes remember the read?');
    expect(screen.getByLabelText('What is unclear?')).toBeDisabled();
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('A draft I want to keep.');
  });

  it('allows uncertainty without guessing and keeps mounted lesson instances independent', () => {
    render(React.createElement('div', null, React.createElement(ExplainItTwice), React.createElement(ExplainItTwice)));
    const counts = screen.getAllByLabelText('Final seat count');
    expect(counts[0].id).not.toBe(counts[1].id);
    fireEvent.click(screen.getAllByLabelText('I’m unsure')[0]);
    fireEvent.change(screen.getByLabelText('What is unclear?'), { target: { value: 'What does a transaction protect?' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Commit first response' })[0]);
    expect(counts[0]).toBeDisabled();
    expect(counts[1]).toBeEnabled();
    expect(screen.getAllByRole('heading', { name: /seats left. Confirmation/ })).toHaveLength(1);
  });
});
