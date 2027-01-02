import { describe, expect, it } from 'vitest';
import { getConversationalTransition } from '../lib/voice-speech-engine';

describe('getConversationalTransition', () => {
  it('uses neutral transitions instead of blind escalating praise', () => {
    const banned = /great points|very well explained|excellent breakdown|thoughtful explanation/i;
    for (let nextIndex = 1; nextIndex <= 5; nextIndex++) {
      const text = getConversationalTransition(nextIndex, 5);
      expect(text).not.toMatch(banned);
      expect(text.trim().length).toBeGreaterThan(0);
    }

    const twoRoundFinal = getConversationalTransition(4, 5, { roundFormat: 'viva_then_coding' });
    expect(twoRoundFinal).not.toMatch(banned);
    expect(twoRoundFinal).toContain('final viva question');
  });
});
