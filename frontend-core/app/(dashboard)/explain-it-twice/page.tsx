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
      <div className="rounded-2xl border border-stone-800 bg-[#28201E] p-4 shadow-md shadow-black/40 sm:p-6">
        <PageHeader
          title="Explain it twice"
          description="Predict the outcome, replay two requests, test a fix and explain it in a new setting."
          action={<span className="inline-block whitespace-nowrap rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-xs font-semibold text-orange-300">
            {QUESTION_BANK.length} scenarios · Ungraded
          </span>}
        />
      </div>

      <ExplainItTwice randomizeOnMount showBankControls rememberInTab />
    </div>
  );
}
