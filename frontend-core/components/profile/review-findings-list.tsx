import React from 'react';
import type { ReviewFinding } from '@/types';

interface ReviewFindingsListProps {
  findings?: ReviewFinding[];
  fallbackFixes?: string[];
  variant?: 'default' | 'compact';
}

export function ReviewFindingsList({
  findings,
  fallbackFixes,
  variant = 'default',
}: ReviewFindingsListProps) {
  if (findings && findings.length > 0) {
    return (
      <div className="space-y-2.5">
        {findings.map((finding, idx) => {
          const isUninspected = finding.path.trim().toLowerCase() === 'uninspected';
          const quotedPassage = typeof finding.quoted_passage === 'string' && finding.quoted_passage.trim()
            ? finding.quoted_passage.trim()
            : null;
          return (
            <div
              key={`${finding.path}-${idx}`}
              className="rounded-xl border border-stone-800 bg-stone-900/60 p-3 text-xs leading-relaxed text-stone-300 space-y-1.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#D93829]/20 text-[10px] font-bold text-red-400">
                  {idx + 1}
                </span>
                <code
                  className={
                    isUninspected
                      ? 'rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300'
                      : 'rounded bg-stone-800 px-1.5 py-0.5 font-mono text-[10px] text-stone-200'
                  }
                >
                  {isUninspected ? 'uninspected' : finding.path}
                </code>
              </div>
              {quotedPassage && (
                <blockquote className="rounded-lg border-l-2 border-orange-500/70 bg-stone-950/70 px-3 py-1.5 font-mono text-[11px] text-stone-200">
                  <span className="mr-1.5 font-sans text-[10px] font-semibold uppercase tracking-wider text-orange-400">
                    Quoted:
                  </span>
                  &ldquo;{quotedPassage}&rdquo;
                </blockquote>
              )}
              <p className="text-stone-300">
                <span className="font-semibold text-stone-400">Evidence: </span>
                {finding.evidence}
              </p>
              <p className="text-stone-300">
                <span className="font-semibold text-stone-400">Why it matters: </span>
                {finding.why_it_matters}
              </p>
              <p className="text-stone-200">
                <span className="font-semibold text-stone-400">Fix: </span>
                {finding.fix}
              </p>
              {variant === 'default' && (
                <p className="text-stone-400">
                  <span className="font-semibold text-stone-400">Retest: </span>
                  {finding.retest}
                </p>
              )}
              {variant === 'compact' && (
                <p className="text-[11px] text-stone-400">
                  <span className="font-semibold text-stone-400">Retest: </span>
                  {finding.retest}
                </p>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  if (!fallbackFixes || fallbackFixes.length === 0) return null;

  return (
    <div className="space-y-2">
      {fallbackFixes.map((fix, idx) => (
        <div
          key={idx}
          className="flex items-start gap-2.5 rounded-xl border border-stone-800 bg-stone-900/60 p-3 text-xs leading-relaxed text-stone-300"
        >
          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#D93829]/20 text-[10px] font-bold text-red-400">
            {idx + 1}
          </span>
          <span className="flex-1">{fix}</span>
        </div>
      ))}
    </div>
  );
}
