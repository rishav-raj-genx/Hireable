import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { InterviewSession, LiveKitResultsPayload } from '../types';
import ResultsPage from '../app/(dashboard)/dashboard/interview/results/[id]/page';
import { selectPracticeTopic } from '../lib/constructed/practice-topic';

const mocks = vi.hoisted(() => ({
  session: null as InterviewSession | null, hydrated: true,
  live: { currentInterview: null as { interviewId: string; results: LiveKitResultsPayload } | null },
  push: vi.fn(), maybeSingle: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/stores/auth-store', () => ({ useAuthStore: () => ({ user: null }) }));
vi.mock('@/stores/interview-store', () => ({ useInterviewStore: () => ({ getSession: () => mocks.session, isHydrated: mocks.hydrated }) }));
vi.mock('@/stores/livekit-interview-store', () => ({ useLiveKitInterviewStore: () => mocks.live }));
vi.mock('@/lib/supabase-client', () => ({ supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.maybeSingle }) }) }) } }));
vi.mock('recharts', () => ({
  ResponsiveContainer: () => null, RadarChart: () => null, Radar: () => null,
  PolarGrid: () => null, PolarAngleAxis: () => null, PolarRadiusAxis: () => null,
  BarChart: () => null, Bar: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null,
}));

function demoFixture(): InterviewSession {
  return {
    id: 'demo-private', userId: 'private-name', status: 'completed', createdAt: '2026-12-16',
    config: { type: 'technical', targetRole: 'Engineer', topics: [], difficulty: 'medium', experienceLevel: 'entry_level', durationMinutes: 15 },
    questions: [{ id: 'q1', topic: 'Systems', questionText: 'Explain capacity.', questionType: 'open_ended' }],
    answers: [{ questionId: 'q1', answerText: 'I use a transaction.', submittedAt: '2026-12-16' }],
    feedback: { sessionId: 'demo-private', overallScore: 73, summary: 'Saved demo feedback.', strongestTopics: [], weakAreas: [], recommendedPracticeTopics: [], questionFeedback: [] },
  };
}
function liveFixture(): LiveKitResultsPayload {
  return {
    finalScore: 81, overallReadinessDelta: 4, summary: 'Saved live feedback.', timestamp: 1, categoryScores: [], suggestedFixes: [],
    transcript: [
      { id: 'q', speaker: 'interviewer', text: 'Explain transactions.', timestamp: 0, final: true },
      { id: 'a', speaker: 'student', text: 'Private learner: simultaneous requests can share a saved read.', timestamp: 1, final: true },
    ],
  };
}
beforeEach(() => {
  mocks.session = demoFixture(); mocks.hydrated = true; mocks.live.currentInterview = null;
  mocks.maybeSingle.mockResolvedValue({ data: null }); localStorage.clear(); sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function openLesson(): Promise<HTMLDetailsElement> {
  const card = screen.getByRole('region', { name: 'Explain it twice practice' });
  const details = card.querySelector('details');
  if (!details) throw new Error('Missing expandable lesson');
  details.open = true; fireEvent(details, new Event('toggle'));
  await waitFor(() => expect(screen.getByRole('spinbutton', { hidden: true })).toBeVisible());
  return details;
}
async function reopenWithoutChangingReport(report: object): Promise<void> {
  const before = JSON.stringify(report);
  const details = await openLesson();
  fireEvent.change(screen.getByLabelText('Why do you expect that outcome?'), { target: { value: 'Local practice draft' } });
  details.open = false; fireEvent(details, new Event('toggle'));
  expect(screen.getByRole('spinbutton', { hidden: true })).not.toBeVisible();
  details.open = true; fireEvent(details, new Event('toggle'));
  expect(screen.getByLabelText('Why do you expect that outcome?')).toHaveValue('Local practice draft');
  expect(JSON.stringify(report)).toBe(before);
  expect(mocks.push).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0); expect(sessionStorage.length).toBe(0);
  const card = screen.getByRole('region', { name: 'Explain it twice practice' });
  for (const privateText of ['private-name', 'demo-private', 'intv_private', 'Private learner', 'Saved live feedback', 'Saved demo feedback']) expect(card).not.toHaveTextContent(privateText);
  expect(card.querySelector('a')).toBeNull();
}

describe('results lesson integration', () => {
  it('opens after completed demo feedback and preserves the report on reopening', async () => {
    const report = mocks.session;
    if (!report) throw new Error('Missing demo fixture');
    render(React.createElement(ResultsPage, { params: { id: report.id } }));
    expect(screen.getByText('Saved demo feedback.')).toBeVisible();
    expect(screen.getByText(/Does putting each request inside a transaction/)).toBeVisible();
    await reopenWithoutChangingReport(report);
    expect(screen.getByText('Saved demo feedback.')).toBeVisible();
  });
  it('opens after completed live feedback and leaves the audit player and score intact', async () => {
    const report = liveFixture();
    mocks.live.currentInterview = { interviewId: 'intv_private', results: report };
    mocks.maybeSingle.mockResolvedValue({ data: { result: report } });
    render(React.createElement(ResultsPage, { params: { id: 'intv_private' } }));
    expect(await screen.findByText('Saved live feedback.')).toBeVisible();
    expect(screen.getByText(/What happens when two requests read/)).toBeVisible();
    await reopenWithoutChangingReport(report);
    expect(screen.getByText('81')).toBeVisible();
    expect(screen.getByText('Private learner: simultaneous requests can share a saved read.')).toBeVisible();
  });
  it.each(['demo', 'live'])('offers the full generic lesson with an empty %s transcript', async variant => {
    const report = liveFixture(); report.transcript = [];
    if (variant === 'demo' && mocks.session) mocks.session.answers = [];
    if (variant === 'live') {
      mocks.live.currentInterview = { interviewId: 'intv_private', results: report };
      mocks.maybeSingle.mockResolvedValue({ data: { result: report } });
    }
    render(React.createElement(ResultsPage, { params: { id: variant === 'demo' ? 'demo-private' : 'intv_private' } }));
    await screen.findByRole('region', { name: 'Explain it twice practice' });
    expect(screen.queryByText(/Suggested starting question/)).toBeNull();
    await openLesson();
    expect(screen.getByRole('button', { name: 'Commit first response' })).toBeEnabled();
  });
  it('preserves demo loading, missing and incomplete fallbacks', () => {
    mocks.hydrated = false;
    const view = render(React.createElement(ResultsPage, { params: { id: 'demo-private' } }));
    expect(screen.getByText('Loading results...')).toBeVisible();
    expect(screen.queryByText('Explain it twice')).toBeNull();
    mocks.hydrated = true; mocks.session = null;
    view.rerender(React.createElement(ResultsPage, { params: { id: 'demo-private' } }));
    expect(screen.getByText('Results not available.')).toBeVisible();
    expect(mocks.push).toHaveBeenCalledWith('/dashboard/interviews');
    mocks.session = demoFixture(); mocks.session.status = 'in_progress';
    view.rerender(React.createElement(ResultsPage, { params: { id: 'demo-private' } }));
    expect(screen.queryByText('Explain it twice')).toBeNull();
  });
  it('keeps live loading and empty-feedback states free of practice', async () => {
    const view = render(React.createElement(ResultsPage, { params: { id: 'intv_private' } }));
    expect(screen.getByText('Loading results...')).toBeVisible();
    expect(screen.queryByText('Explain it twice')).toBeNull(); view.unmount();
    const report = liveFixture(); report.summary = '';
    mocks.live.currentInterview = { interviewId: 'intv_private', results: report };
    mocks.maybeSingle.mockResolvedValue({ data: { result: report } });
    render(React.createElement(ResultsPage, { params: { id: 'intv_private' } }));
    await screen.findByText('Round 1 Viva Complete');
    expect(screen.queryByText('Explain it twice')).toBeNull();
  });
});

describe('local topic selection', () => {
  it('normalizes shapes and matches only student words', () => {
    expect(selectPracticeTopic(JSON.stringify([{ role: 'candidate', content: 'TRANSACTIONS' }]))).toBe('transactions');
    expect(selectPracticeTopic([{ role: 'user', message: 'capacity' }])).toBe('capacity');
    expect(selectPracticeTopic([{ speaker: 'student', text: 'simultaneous requests' }])).toBe('simultaneous-requests');
    for (const value of [undefined, [], 'invalid', [{ speaker: 'interviewer', text: 'transactions capacity simultaneous requests' }], [{ text: 'transactions' }], [{ role: 'student', text: 'transactional incapacity' }]]) expect(selectPracticeTopic(value)).toBeNull();
  });
});
