'use client';

import { useState } from 'react';
import type { PracticeTopic } from '../../lib/constructed/practice-topic';
import { QUESTION_BANK } from '../../lib/constructed/question-bank';
import ExplainItTwice from './ExplainItTwice';

interface ResultsPracticeCardProps {
  readonly topic: PracticeTopic | null;
}

const startingQuestions: Record<PracticeTopic, string> = {
  'simultaneous-requests': 'What happens when two requests read the last available unit before either writes?',
  transactions: 'Does putting each request inside a transaction guarantee only one confirmation?',
  capacity: 'How can the final count be zero while two people receive confirmation for one unit?',
};

export default function ResultsPracticeCard({ topic }: ResultsPracticeCardProps) {
  const [opened, setOpened] = useState(false);

  return (
    <section aria-label="Explain it twice practice" className="rounded-2xl border border-stone-800 bg-stone-900 p-5 text-stone-200 shadow-md shadow-black/40">
      <div className="inline-flex items-center rounded-full border border-orange-500/30 bg-orange-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-orange-400">
        Interactive Practice · {QUESTION_BANK.length} Scenarios
      </div>
      <h2 className="mt-2.5 text-sm font-semibold text-stone-100">Explain it twice</h2>
      <p className="mt-2 text-xs text-stone-400">
        Predict, replay, repair, then explain a new problem. Optional practice stays in this page’s memory and does not change your interview report or score.
      </p>
      {topic && <p className="mt-2 text-xs text-stone-300">
        Suggested starting question: {startingQuestions[topic]} This topic hint selects practice; it does not assess your competence.
      </p>}
      <details className="mt-3" onToggle={event => {
        if (event.currentTarget.open) setOpened(true);
      }}>
        <summary className="cursor-pointer rounded-lg px-2 py-2 text-sm font-medium text-stone-200 hover:bg-stone-800/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-red-300">
          Open the full lesson
        </summary>
        {opened && (
          <div className="mt-3">
            <ExplainItTwice randomizeOnMount showBankControls topicHint={topic} />
          </div>
        )}
      </details>
    </section>
  );
}
