import { normalizeInterviewTranscript } from '../interview-history';

export type PracticeTopic = 'simultaneous-requests' | 'transactions' | 'capacity';

export function selectPracticeTopic(transcript: unknown): PracticeTopic | null {
  for (const turn of normalizeInterviewTranscript(transcript)) {
    if (turn.speaker !== 'student') continue;
    const text = turn.text.normalize('NFKC').toLowerCase();
    if (/\b(simultaneous\s+requests?|concurrent\s+requests?|requests?\s+at\s+the\s+same\s+time)\b/u.test(text)) {
      return 'simultaneous-requests';
    }
    if (/\btransactions?\b/u.test(text)) return 'transactions';
    if (/\bcapacity\b/u.test(text)) return 'capacity';
  }
  return null;
}
