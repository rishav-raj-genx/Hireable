import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import {
  BrowserSpeechRecognizer,
  mergeTranscriptSegments,
} from '@/lib/voice-speech-engine';
import { useLiveKitInterview } from '@/hooks/use-livekit-interview';

interface MockSpeechInstance {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onresult: ((event: unknown) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  abort: ReturnType<typeof vi.fn>;
}

describe('mergeTranscriptSegments', () => {
  it('merges cumulative prefixes and multi-word overlaps without duplicating text', () => {
    expect(
      mergeTranscriptSegments(
        'I checked fifteen invoices',
        'I checked fifteen invoices'
      )
    ).toBe('I checked fifteen invoices');

    expect(
      mergeTranscriptSegments(
        'I checked fifteen',
        'I checked fifteen invoices'
      )
    ).toBe('I checked fifteen invoices');

    expect(
      mergeTranscriptSegments(
        'I checked fifteen invoices',
        'fifteen invoices and found two duplicates'
      )
    ).toBe('I checked fifteen invoices and found two duplicates');

    expect(mergeTranscriptSegments('yes', 'yes')).toBe('yes yes');
  });
});

describe('BrowserSpeechRecognizer interim preservation and deduplication (Issue #55)', () => {
  const windowRecord = window as unknown as Record<string, unknown>;
  const originalRecognition = windowRecord.SpeechRecognition;
  const originalMediaDevices = navigator.mediaDevices;

  afterEach(() => {
    vi.useRealTimers();
    windowRecord.SpeechRecognition = originalRecognition;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  function installMockRecognition(): MockSpeechInstance[] {
    const instances: MockSpeechInstance[] = [];
    class MockRecognition implements MockSpeechInstance {
      public continuous = false;
      public interimResults = false;
      public maxAlternatives = 1;
      public lang = '';
      public onresult: ((event: unknown) => void) | null = null;
      public onerror: ((event: { error: string }) => void) | null = null;
      public onend: (() => void) | null = null;
      public start = vi.fn();
      public stop = vi.fn();
      public abort = vi.fn();
      constructor() {
        instances.push(this);
      }
    }
    windowRecord.SpeechRecognition = MockRecognition;
    return instances;
  }

  it('preserves uncommitted interim text across normal onend restarts', () => {
    vi.useFakeTimers();
    const instances = installMockRecognition();
    const transcripts: Array<{ text: string; isFinal: boolean }> = [];

    const recognizer = new BrowserSpeechRecognizer();
    recognizer.start((text, isFinal) => {
      transcripts.push({ text, isFinal });
    });

    const first = instances[0];
    first.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal: false,
          length: 1,
          0: { transcript: 'I checked fifteen invoices', confidence: 0.8 },
        },
      },
    });
    expect(recognizer.getAccumulatedText()).toBe('I checked fifteen invoices');

    first.onend?.();
    vi.advanceTimersByTime(350);

    first.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal: true,
          length: 1,
          0: { transcript: 'sorry, fifty invoices. Two were duplicates.', confidence: 0.9 },
        },
      },
    });

    expect(recognizer.getAccumulatedText()).toBe(
      'I checked fifteen invoices sorry, fifty invoices. Two were duplicates.'
    );
    expect(transcripts[transcripts.length - 1]?.text).toBe(
      'I checked fifteen invoices sorry, fifty invoices. Two were duplicates.'
    );
  });

  it('does not duplicate cumulative final segments when resultIndex resets to 0', () => {
    const instances = installMockRecognition();
    const transcripts: string[] = [];

    const recognizer = new BrowserSpeechRecognizer();
    recognizer.start((text) => {
      transcripts.push(text);
    });

    const rec = instances[0];
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal: true,
          length: 1,
          0: { transcript: 'I checked fifteen invoices', confidence: 0.85 },
        },
      },
    });
    rec.onresult?.({
      resultIndex: 0,
      results: {
        length: 2,
        0: {
          isFinal: true,
          length: 1,
          0: { transcript: 'I checked fifteen invoices', confidence: 0.85 },
        },
        1: {
          isFinal: true,
          length: 1,
          0: { transcript: 'Two were duplicates.', confidence: 0.9 },
        },
      },
    });

    expect(recognizer.getAccumulatedText()).toBe(
      'I checked fifteen invoices Two were duplicates.'
    );
    expect(transcripts).toEqual([
      'I checked fifteen invoices',
      'I checked fifteen invoices Two were duplicates.',
    ]);
  });

  it('surfaces network error immediately and preserves interim words across reconnect', () => {
    vi.useFakeTimers();
    const instances = installMockRecognition();
    const errors: string[] = [];

    const recognizer = new BrowserSpeechRecognizer();
    recognizer.start(vi.fn(), (err) => {
      errors.push(err);
    });

    const first = instances[0];
    first.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal: false,
          length: 1,
          0: { transcript: 'I checked fifteen invoices', confidence: 0.72 },
        },
      },
    });

    first.onerror?.({ error: 'network' });
    expect(errors).toEqual(['network']);
    expect(first.abort).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1250);
    expect(instances).toHaveLength(2);

    const second = instances[1];
    second.onresult?.({
      resultIndex: 0,
      results: {
        length: 1,
        0: {
          isFinal: true,
          length: 1,
          0: { transcript: 'Two were duplicates.', confidence: 0.91 },
        },
      },
    });

    expect(recognizer.getAccumulatedText()).toBe(
      'I checked fifteen invoices Two were duplicates.'
    );
  });

  it('replaces student_voice_active in place on submit instead of duplicating student turns', async () => {
    const instances = installMockRecognition();
    const fakeTrack = { id: 't1', readyState: 'live', enabled: true, stop: vi.fn() } as unknown as MediaStreamTrack;
    const fakeStream = { getAudioTracks: () => [fakeTrack], getTracks: () => [fakeTrack] } as unknown as MediaStream;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => []),
        getUserMedia: vi.fn(async () => fakeStream),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const stableTopics = ['PostgreSQL'];
    const { result } = renderHook(() =>
      useLiveKitInterview({ targetRole: 'Backend Engineer', topics: stableTopics })
    );

    await act(async () => {
      await result.current.startListeningToCandidate();
    });

    const rec = instances[instances.length - 1];
    act(() => {
      rec.onresult?.({
        resultIndex: 0,
        results: {
          length: 1,
          0: {
            isFinal: true,
            length: 2,
            0: { transcript: 'I checked fifteen invoices', confidence: 0.68 },
            1: { transcript: 'I checked fifty invoices', confidence: 0.62 },
          },
        },
      });
    });

    expect(
      result.current.transcripts.filter((item) => item.id === 'student_voice_active')
    ).toHaveLength(1);

    await act(async () => {
      await result.current.submitCandidateAnswer('I checked fifteen invoices');
    });

    const studentTurns = result.current.transcripts.filter((item) => item.speaker === 'student');
    expect(studentTurns).toHaveLength(1);
    expect(studentTurns[0].id).toMatch(/^ans_/);
    expect(studentTurns[0].text).toBe('I checked fifteen invoices');
    expect(studentTurns[0].rawSttText).toBe('I checked fifteen invoices');
    expect(studentTurns[0].markingDeferred).toBe(true);
    expect(
      result.current.transcripts.filter((item) => item.id === 'student_voice_active')
    ).toHaveLength(0);
  });
});
