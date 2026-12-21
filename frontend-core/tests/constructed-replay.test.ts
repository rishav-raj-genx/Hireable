import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ExplainItTwice from '../components/constructed/ExplainItTwice';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function begin(count: string = '0', recipients: string = 'A'): void {
  render(React.createElement(ExplainItTwice));
  expect(screen.queryByRole('region', { name: 'Replay the requests' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Final seat count'), { target: { value: count } });
  fireEvent.change(screen.getByLabelText('Who receives confirmation?'), { target: { value: recipients } });
  fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: 'My first explanation.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Commit first response' }));
}

function next(times: number = 1): void {
  for (let index = 0; index < times; index += 1) fireEvent.click(screen.getByRole('button', { name: 'Next' }));
}

function lane(actor: 'A' | 'B'): HTMLElement {
  return screen.getByRole('region', { name: `Replay user ${actor}` });
}

function comparison(): HTMLElement {
  return screen.getByRole('region', { name: 'This order compared with your first prediction' });
}

function history(): HTMLElement {
  return screen.getByRole('region', { name: 'Text history' });
}

describe('request replay', () => {
  it('starts manually and rewinds the failure, keeping cached reads, inventory, promises and feedback in sync', () => {
    begin();
    expect(screen.getByRole('status')).toHaveTextContent('Step 0 of 4 · Shared inventory: 1');
    expect(lane('A')).toHaveTextContent('Cached read: Not read yet');
    expect(lane('B')).toHaveTextContent('Cached read: Not read yet');
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Play automatically' })).toBeEnabled();
    expect(comparison()).not.toHaveTextContent('final number alone');
    next();
    expect(lane('A')).toHaveTextContent('Cached read: 1');
    expect(lane('B')).toHaveTextContent('Cached read: Not read yet');
    next(2);
    expect(screen.getByRole('status')).toHaveTextContent('Step 3 of 4 · Shared inventory: 0');
    expect(screen.getByRole('region', { name: 'Confirmations (1)' })).toHaveTextContent('User A · confirmed at step 3');
    expect(history()).not.toHaveTextContent('Capacity violated');
    next();
    expect(screen.getByRole('status')).toHaveTextContent('Capacity violated at this step');
    expect(screen.getByRole('region', { name: 'Confirmations (2)' })).toHaveTextContent('User B · confirmed at step 4');
    expect(history()).toHaveTextContent('B uses saved 1 minus one to write 0 (previously 0)');
    expect(within(history()).getAllByRole('listitem')).toHaveLength(4);
    expect(comparison()).toHaveTextContent('final number alone hid the extra promise');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('status')).not.toHaveTextContent('Capacity violated');
    expect(lane('B')).toHaveTextContent('Read complete; write pending.');
    expect(screen.getByRole('region', { name: 'Confirmations (1)' })).not.toHaveTextContent('User B');
    expect(within(history()).getAllByRole('listitem')).toHaveLength(3);
    expect(comparison()).toHaveTextContent('Replay in progress');
    expect(comparison()).not.toHaveTextContent('final number alone');
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('My first explanation.');
    expect(screen.getByLabelText('Final seat count')).toHaveValue(0);
    expect(screen.getByLabelText('Who receives confirmation?')).toHaveValue('A');
    expect(screen.getByLabelText('Final seat count')).toBeDisabled();
  });

  it('switches to a serial schedule, rejects the second caller and restores exact preceding states', () => {
    begin();
    next(4);
    const selector = screen.getByLabelText('Execution order');
    expect(within(selector).getAllByRole('option')).toHaveLength(6);
    fireEvent.change(selector, { target: { value: '0' } });
    expect(screen.getByRole('status')).toHaveTextContent('Step 0 of 4 · Shared inventory: 1');
    expect(history()).toHaveTextContent('No events have run.');
    next(3);
    expect(lane('B')).toHaveTextContent('Cached read: 0');
    const previousHistory = history().textContent;
    next();
    expect(screen.getByRole('status')).toHaveTextContent('B saved 0, so the request is rejected');
    expect(screen.getByRole('status')).not.toHaveTextContent('Capacity violated');
    expect(screen.getByRole('region', { name: 'Confirmations (1)' })).toHaveTextContent('User A · confirmed at step 2');
    expect(comparison()).toHaveTextContent('Your prediction matches this order. Which ordering allows the extra promise?');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(history().textContent).toBe(previousHistory);
    expect(lane('B')).toHaveTextContent('Read complete; write pending.');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(lane('B')).toHaveTextContent('Cached read: Not read yet');
    fireEvent.click(screen.getByRole('button', { name: 'Restart replay' }));
    expect(screen.getByRole('status')).toHaveTextContent('Step 0 of 4 · Shared inventory: 1');
    expect(screen.getByRole('region', { name: 'Confirmations (0)' })).toHaveTextContent('No confirmations yet');
    expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('My first explanation.');
  });

  it('derives the negative-count explanation from the selected schedule and asks correct predictors to vary it', () => {
    begin('-1', 'both');
    next(4);
    expect(comparison()).toHaveTextContent('A writes 0 from saved 1; B writes 0 from saved 1');
    expect(comparison()).toHaveTextContent('not two decrements of the current count');
    fireEvent.change(screen.getByLabelText('Execution order'), { target: { value: '5' } });
    next(4);
    expect(comparison()).toHaveTextContent('B writes 0 from saved 1');
    expect(comparison()).not.toHaveTextContent('A writes 0');
    cleanup();
    begin('0', 'both');
    next(4);
    expect(comparison()).toHaveTextContent('Which ordering avoids the extra promise?');
  });

  it('plays only on request, pauses and cancels playback on manual navigation, schedule changes and completion', () => {
    vi.useFakeTimers();
    begin();
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole('status')).toHaveTextContent('Step 0 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Play automatically' }));
    act(() => vi.advanceTimersByTime(1400));
    expect(screen.getByRole('status')).toHaveTextContent('Step 1 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    act(() => vi.advanceTimersByTime(5000));
    expect(screen.getByRole('status')).toHaveTextContent('Step 1 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Play automatically' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    act(() => vi.advanceTimersByTime(1400));
    expect(screen.getByRole('status')).toHaveTextContent('Step 0 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Play automatically' }));
    fireEvent.change(screen.getByLabelText('Execution order'), { target: { value: '0' } });
    act(() => vi.advanceTimersByTime(1400));
    expect(screen.getByRole('status')).toHaveTextContent('Step 0 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Play automatically' }));
    for (let index = 0; index < 4; index += 1) act(() => vi.advanceTimersByTime(1400));
    expect(screen.getByRole('status')).toHaveTextContent('Step 4 of 4');
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
