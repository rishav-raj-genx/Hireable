import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TextInterviewChat } from '@/components/interview/text-interview-chat';

const hoisted = vi.hoisted(() => ({
  getSession: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('@/lib/supabase-client', () => ({
  supabase: {
    auth: {
      getSession: hoisted.getSession,
    },
  },
}));

vi.mock('sonner', () => ({
  toast: {
    info: hoisted.toastInfo,
    error: hoisted.toastError,
  },
}));

interface MockSocketInstance {
  readyState: number;
  sent: string[];
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  sendImpl: ((data: string) => void) | null;
  close: () => void;
}

describe('Issue #61: TextInterviewChat persistence, reconnect, and confirmations', () => {
  let sockets: MockSocketInstance[] = [];
  let nextSendImpl: ((data: string) => void) | null = null;

  class MockWebSocket implements MockSocketInstance {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = MockWebSocket.OPEN;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    sendImpl: ((data: string) => void) | null = nextSendImpl;

    constructor() {
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState === MockWebSocket.OPEN) {
          this.onopen?.();
        }
      });
    }

    send(data: string) {
      if (this.sendImpl) {
        this.sendImpl(data);
        return;
      }
      this.sent.push(data);
    }

    close() {
      this.readyState = MockWebSocket.CLOSED;
      this.onclose?.();
    }
  }

  beforeEach(() => {
    vi.clearAllMocks();
    sockets = [];
    nextSendImpl = null;
    sessionStorage.clear();
    hoisted.getSession.mockResolvedValue({ data: { session: { access_token: 'tok-61' } } });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('WebSocket', MockWebSocket);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('restores messages, draft, questionCount, and anchors to earliest server startedAt without reopening WS', async () => {
    const serverStart = new Date(Date.now() - 5 * 60_000).toISOString();
    const laterClientStart = new Date(Date.now() - 60_000).toISOString();
    sessionStorage.setItem(
      'text_interview_state_intv_61',
      JSON.stringify({
        messages: [
          { id: 'q1', speaker: 'interviewer', text: 'Explain event loops.', timestamp: Date.now() - 40_000, final: true },
          { id: 'a1', speaker: 'student', text: 'Microtasks run before macrotasks.', timestamp: Date.now() - 30_000, final: true },
        ],
        questionCount: 1,
        draftAnswer: 'Still drafting my second answer',
        startedAt: laterClientStart,
        readyToFinish: false,
      }),
    );

    const { rerender } = render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_61',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        onFinish: vi.fn().mockResolvedValue(undefined),
      }),
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    expect(screen.getByText('Explain event loops.')).toBeTruthy();
    expect(screen.getByText('Microtasks run before macrotasks.')).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Still drafting my second answer');

    await waitFor(() => expect(sockets[0].sent).toHaveLength(1));
    const resumeMsg = JSON.parse(sockets[0].sent[0]) as { event: string; question_number: number; transcript: unknown[] };
    expect(resumeMsg.event).toBe('resume');
    expect(resumeMsg.question_number).toBe(1);
    expect(resumeMsg.transcript).toHaveLength(2);

    rerender(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_61',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        startedAt: serverStart,
        onFinish: vi.fn().mockResolvedValue(undefined),
      }),
    );

    await waitFor(() => {
      expect(screen.getByText(/^(09|10):/)).toBeTruthy();
    });
    expect(sockets).toHaveLength(1);
    const saved = JSON.parse(sessionStorage.getItem('text_interview_state_intv_61') ?? '{}') as { startedAt: string };
    expect(saved.startedAt).toBe(serverStart);
  });

  it('requires confirmation on End Viva and preserves draft/transcript when leaving', async () => {
    const onAbandon = vi.fn();
    render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_abandon',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        onFinish: vi.fn().mockResolvedValue(undefined),
        onAbandon,
      }),
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Unsent draft answer' } });

    fireEvent.click(screen.getByRole('button', { name: /End Viva/i }));
    expect(onAbandon).not.toHaveBeenCalled();
    expect(screen.getByText('Leave this text interview?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Keep interviewing' }));
    expect(onAbandon).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Unsent draft answer');

    fireEvent.click(screen.getByRole('button', { name: /End Viva/i }));
    fireEvent.click(screen.getByRole('button', { name: /Leave & keep draft/i }));
    expect(onAbandon).toHaveBeenCalledTimes(1);

    const saved = JSON.parse(sessionStorage.getItem('text_interview_state_intv_abandon') ?? '{}') as { draftAnswer: string };
    expect(saved.draftAnswer).toBe('Unsent draft answer');
  });

  it('requires confirmation on Finish & Score, warns about unsent drafts, and preserves state if onFinish rejects', async () => {
    const onFinish = vi.fn().mockRejectedValue(new Error('save failed'));
    sessionStorage.setItem(
      'text_interview_state_intv_finish',
      JSON.stringify({
        messages: [
          { id: 'q1', speaker: 'interviewer', text: 'Q1', timestamp: Date.now() - 10_000, final: true },
          { id: 'a1', speaker: 'student', text: 'A1', timestamp: Date.now() - 5_000, final: true },
        ],
        questionCount: 3,
        draftAnswer: 'Unsent final point',
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        readyToFinish: true,
      }),
    );

    render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_finish',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        onFinish,
      }),
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /Finish & Score/i }));
    expect(screen.getByText('Finish and score this interview?')).toBeTruthy();
    expect(screen.getByText(/unsent draft in the answer box/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Keep answering' }));
    expect(onFinish).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Finish & Score/i }));
    fireEvent.click(screen.getByRole('button', { name: /Finish & submit/i }));

    await waitFor(() => {
      expect(sockets[0].sent.some((raw) => raw.includes('"event":"finish"'))).toBe(true);
    });

    await act(async () => {
      sockets[0].onmessage?.({
        data: JSON.stringify({
          event: 'result',
          result: { interview_score: 74, summary: 'Done.' },
        }),
      });
    });

    await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
    expect(sessionStorage.getItem('text_interview_state_intv_finish')).not.toBeNull();
  });

  it('preserves draft when send fails and shows reconnect UI after socket close', async () => {
    render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_reconnect',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        onFinish: vi.fn().mockResolvedValue(undefined),
      }),
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Draft kept on failure' } });

    sockets[0].sendImpl = () => {
      throw new Error('socket write failed');
    };
    fireEvent.click(screen.getByRole('button', { name: /Submit Answer/i }));

    expect(textarea.value).toBe('Draft kept on failure');
    expect(screen.getByText(/draft is preserved/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Reconnect & Resume/i }));
    await waitFor(() => expect(sockets.length).toBeGreaterThanOrEqual(2));
  });

  it('Issue #60: never restarts WebSocket when parent re-renders with new inline callbacks, topics, or metadata', async () => {
    const { rerender } = render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_60_stable',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        topics: ['Queues'],
        onFinish: async () => undefined,
      }),
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    await act(async () => {
      sockets[0].onmessage?.({
        data: JSON.stringify({ event: 'question', text: 'Question 2: explain backpressure.' }),
      });
    });
    expect(screen.getByText('Question #1')).toBeTruthy();

    rerender(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_60_stable',
        targetRole: 'Senior Backend Engineer',
        durationMinutes: 20,
        topics: ['Queues', 'Caching'],
        jobDescription: 'Async metadata loaded after mount',
        onFinish: async () => undefined,
      }),
    );

    expect(sockets).toHaveLength(1);
    expect(screen.getByText('Question 2: explain backpressure.')).toBeTruthy();
  });

  it('Issue #60: waits for server scoring instead of fabricating 58/100 after 3s, surfaces retryable pending state, and accepts late result', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onFinish = vi.fn().mockResolvedValue(undefined);
      sessionStorage.setItem(
        'text_interview_state_intv_60_slow',
        JSON.stringify({
          messages: [
            { id: 'q1', speaker: 'interviewer', text: 'Explain indexes.', timestamp: Date.now() - 10_000, final: true },
            { id: 'a1', speaker: 'student', text: 'B-trees speed up lookups.', timestamp: Date.now() - 5_000, final: true },
          ],
          questionCount: 3,
          draftAnswer: '',
          startedAt: new Date(Date.now() - 60_000).toISOString(),
          readyToFinish: true,
        }),
      );

      render(
        React.createElement(TextInterviewChat, {
          interviewId: 'intv_60_slow',
          targetRole: 'Backend Engineer',
          durationMinutes: 15,
          onFinish,
        }),
      );

      await waitFor(() => expect(sockets).toHaveLength(1));
      fireEvent.click(screen.getByRole('button', { name: /Finish & Score/i }));
      fireEvent.click(screen.getByRole('button', { name: /Finish & submit/i }));

      await waitFor(() => {
        expect(sockets[0].sent.some((raw) => raw.includes('"event":"finish"'))).toBe(true);
      });

      // Past the old 3s fake-score window — must still wait honestly
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(onFinish).not.toHaveBeenCalled();
      expect(screen.getByText(/Waiting for authoritative server evaluation/i)).toBeTruthy();

      // Past the 30s timeout — must show retryable pending state without fabricating a score
      await act(async () => {
        await vi.advanceTimersByTimeAsync(26_000);
      });
      expect(onFinish).not.toHaveBeenCalled();
      expect(screen.getByText(/taking longer than expected/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: /Retry scoring/i })).toBeTruthy();
      expect(sessionStorage.getItem('text_interview_state_intv_60_slow')).not.toBeNull();

      // Late authoritative server result must still be accepted
      await act(async () => {
        sockets[0].onmessage?.({
          data: JSON.stringify({
            event: 'result',
            result: { interview_score: 84, summary: 'Authoritative server evaluation.' },
          }),
        });
      });
      await waitFor(() => expect(onFinish).toHaveBeenCalledTimes(1));
      const payload = onFinish.mock.calls[0][0] as { finalScore: number; summary: string };
      expect(payload.finalScore).toBe(84);
      expect(payload.summary).toBe('Authoritative server evaluation.');
      expect(sessionStorage.getItem('text_interview_state_intv_60_slow')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Issue #60: enters retryable pending state instead of fabricating scores when socket is closed or drops during finish', async () => {
    const onFinish = vi.fn().mockResolvedValue(undefined);
    sessionStorage.setItem(
      'text_interview_state_intv_60_drop',
      JSON.stringify({
        messages: [
          { id: 'q1', speaker: 'interviewer', text: 'Explain ACID.', timestamp: Date.now() - 10_000, final: true },
          { id: 'a1', speaker: 'student', text: 'Atomicity, consistency, isolation, durability.', timestamp: Date.now() - 5_000, final: true },
        ],
        questionCount: 3,
        draftAnswer: '',
        startedAt: new Date(Date.now() - 60_000).toISOString(),
        readyToFinish: true,
      }),
    );

    render(
      React.createElement(TextInterviewChat, {
        interviewId: 'intv_60_drop',
        targetRole: 'Backend Engineer',
        durationMinutes: 15,
        onFinish,
      }),
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /Finish & Score/i }));
    fireEvent.click(screen.getByRole('button', { name: /Finish & submit/i }));

    await waitFor(() => {
      expect(sockets[0].sent.some((raw) => raw.includes('"event":"finish"'))).toBe(true);
    });

    act(() => {
      sockets[0].close();
    });

    expect(onFinish).not.toHaveBeenCalled();
    expect(screen.getByText(/Connection dropped while waiting for server scoring/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Retry scoring/i })).toBeTruthy();
    expect(sessionStorage.getItem('text_interview_state_intv_60_drop')).not.toBeNull();
  });
});
