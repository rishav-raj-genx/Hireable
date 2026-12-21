import { PageHeader } from '@/components/shared/page-header';
import ExplainItTwice from '@/components/constructed/ExplainItTwice';
import { QUESTION_BANK } from '@/lib/constructed/question-bank';

export const metadata = {
  title: 'Explain It Twice — Hireable',
  description:
    'Interactive 50-scenario concurrency & transaction reasoning lab: predict, replay, repair across all six orderings, and explain a transfer scenario.',
};

export default function ExplainItTwicePage(): React.JSX.Element {
  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-20">
      <div className="rounded-2xl border border-stone-800 bg-[#28201E] p-6 shadow-md shadow-black/40 sm:p-8">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
          <div className="space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.18em] text-orange-400">
              Interactive Reasoning Lab · {QUESTION_BANK.length} Scenarios
            </div>
            <PageHeader
              title="Explain it twice"
              description="Predict what concurrent code does before seeing the trace, replay all six orderings, verify the atomic fix, and explain the same invariant in a new context."
            />
          </div>
          <div className="rounded-xl border border-stone-800 bg-stone-900/70 px-4 py-3 lg:min-w-52">
            <p className="font-mono text-[10px] uppercase tracking-wider text-stone-500">Question Bank</p>
            <p className="mt-1 text-sm font-semibold text-stone-100">{QUESTION_BANK.length} randomized scenarios</p>
            <p className="mt-0.5 text-xs text-stone-400">In-memory only · never affects scores</p>
          </div>
        </div>
      </div>

      <ExplainItTwice randomizeOnMount showBankControls />
    </div>
  );
}
