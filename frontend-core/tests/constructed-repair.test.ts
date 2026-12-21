import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

afterEach(cleanup);

function begin(): void {
  render(React.createElement(ExplainItTwice));
  expect(screen.queryByRole('heading', { name: 'Which fix protects the promise?' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Final seat count'), { target: { value: '0' } });
  fireEvent.change(screen.getByLabelText('Who receives confirmation?'), { target: { value: 'A' } });
  fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: 'My original explanation.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commit first response' }));
}

function choose(label: string): void {
  fireEvent.click(screen.getByRole('radio', { name: label }));
  fireEvent.click(screen.getByRole('button', { name: 'Test chosen fix' }));
}

function allOrders(): HTMLElement[] {
  fireEvent.click(screen.getByRole('button', { name: 'Try all six orders' }));
  return within(screen.getByRole('table')).getAllByRole('row').slice(1);
}

describe('repair experiment', () => {
  it('requires a fix choice and keeps comparisons and SQL behind that choice', () => {
    begin();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('Optional: the database rule in SQL')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test chosen fix' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a proposed fix');
    expect(screen.queryByRole('region', { name: 'Original and chosen fix · same order' })).toBeNull();
    choose('Refresh the display before booking');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Optional: the database rule in SQL').closest('details')).not.toHaveAttribute('open');
  });

  it('demonstrates nonnegative inventory with double confirmation when a conditional failure is ignored', async () => {
    begin();
    choose('Make the update conditional but ignore failure');
    const outcome = screen.getByRole('region', { name: 'Chosen fix outcome' });
    expect(outcome).toHaveTextContent('Remaining: 0 · Confirmations: 2');
    expect(outcome).toHaveTextContent('B received confirmation even though its update returned 0 rows');
    const rows = allOrders();
    expect(rows).toHaveLength(6);
    expect(rows.filter(row => row.textContent?.includes('⚠ Failed'))).toHaveLength(4);
    expect(rows[1]).toHaveTextContent('No reservation change committed for that request');
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Inspect failed order 2' }));
    const trace = screen.getByRole('region', { name: 'Exact trace · order 2' });
    await waitFor(() => expect(trace).toHaveFocus());
    const patchedTrace = screen.getByRole('region', { name: 'Chosen fix trace' });
    const steps = within(patchedTrace).getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    expect(steps[3]).toHaveTextContent('B checks current inventory 0 atomically');
    expect(steps[3]).toHaveTextContent('Inventory: 0 → 0. Returned rows: 0. Reservation change committed: no. Confirmation sent.');
    expect(steps[3]).toHaveTextContent('Capacity violated');
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('My original explanation.');
    expect(screen.getByLabelText('Why do you expect that outcome?')).toBeDisabled();
  });

  it('passes all six orders with exactly one confirmation and zero remaining using the correct policy', () => {
    begin();
    choose('Confirm only after a successful conditional update and commit');
    expect(screen.getByRole('region', { name: 'Original rule outcome' })).toHaveTextContent('Remaining: 0 · Confirmations: 2');
    expect(screen.getByRole('region', { name: 'Chosen fix outcome' })).toHaveTextContent('Remaining: 0 · Confirmations: 1');
    const rows = allOrders();
    expect(rows).toHaveLength(6);
    rows.forEach(row => {
      const cells = within(row).getAllByRole('cell');
      expect(cells[1]).toHaveTextContent('0 / 1');
      expect(cells[1]).toHaveTextContent('Passed');
      expect(row).not.toHaveTextContent('Failed');
    });
    expect(screen.getByText(/All six orders preserve capacity/)).toHaveTextContent('zero returned rows means no reservation and no confirmation');
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Inspect order 2' }));
    const steps = within(screen.getByRole('region', { name: 'Chosen fix trace' })).getAllByRole('listitem');
    expect(steps[3]).toHaveTextContent('Returned rows: 0. Reservation change committed: no. Request rejected; no confirmation.');
    expect(steps[3]).not.toHaveTextContent('Capacity violated');
    fireEvent.click(screen.getByText('Optional: the database rule in SQL'));
    expect(screen.getByText('Optional: the database rule in SQL').closest('details')).toHaveAttribute('open');
    expect(screen.getByText(/UPDATE slots SET/)).toHaveTextContent('WHERE id = $1 AND remaining > 0 RETURNING id');
  });

  it('opens the selected failed order exactly and keeps both comparison rules on that order', () => {
    begin();
    choose('Refresh the display before booking');
    const rows = allOrders();
    expect(rows.filter(row => row.textContent?.includes('⚠ Failed'))).toHaveLength(4);
    fireEvent.click(within(rows[3]).getByRole('button', { name: 'Inspect failed order 4' }));
    expect(screen.getByLabelText('Execution order')).toHaveValue('3');
    expect(screen.getByRole('region', { name: 'Exact trace · order 4' })).toHaveTextContent('B reads → A reads → A writes → B writes');
    for (const label of ['Original trace', 'Chosen fix trace']) {
      const steps = within(screen.getByRole('region', { name: label })).getAllByRole('listitem');
      expect(steps[0]).toHaveTextContent('B reads 1');
      expect(steps[1]).toHaveTextContent('A reads 1');
      expect(steps[3]).toHaveTextContent('B attempts a write using saved 1');
    }
    expect(screen.getByRole('region', { name: 'Replay the requests' })).toHaveTextContent('Step 0 of 4 · Shared inventory: 1');
    fireEvent.change(screen.getByLabelText('Execution order'), { target: { value: '5' } });
    expect(screen.getByRole('region', { name: 'Exact trace · order 6' })).toHaveTextContent('B reads → B writes → A reads → A writes');
    expect(screen.getByRole('region', { name: 'Original rule outcome' })).toHaveTextContent('Remaining: 0 · Confirmations: 1');
    expect(screen.getByRole('region', { name: 'Chosen fix outcome' })).toHaveTextContent('Remaining: 0 · Confirmations: 1');
    expect(screen.getByText(/One passing order does not establish/)).toBeVisible();
  });

  it('clears results when the proposed fix changes so previous evidence cannot label a new choice', () => {
    begin();
    choose('Refresh the display before booking');
    allOrders();
    fireEvent.click(screen.getByRole('button', { name: 'Inspect failed order 2' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Confirm only after a successful conditional update and commit' }));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Chosen fix trace' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Chosen fix outcome' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Test chosen fix' }));
    expect(screen.getByRole('region', { name: 'Chosen fix outcome' })).toHaveTextContent('Remaining: 0 · Confirmations: 1');
    expect(screen.queryByRole('table')).toBeNull();
  });
});
