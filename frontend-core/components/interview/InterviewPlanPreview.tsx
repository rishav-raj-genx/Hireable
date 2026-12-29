'use client';

import React, { useState } from 'react';
import { ArrowLeft, Loader2, Play, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { JdFactsPanel } from '@/components/interview/JdFactsPanel';
import type { JdExtractionResult, PreviewQuestionItem } from '@/lib/jd-extraction';
import type { Difficulty, RoundFormat } from '@/types';

export interface InterviewPlanPreviewProps {
  targetRole: string;
  targetCompany: string;
  difficulty: Difficulty;
  durationMinutes: number;
  roundFormat: RoundFormat;
  mode: 'voice' | 'text';
  provider: 'cloud_api' | 'ollama_local';
  customInstructions: string;
  isCodingOnly: boolean;
  isPremium: boolean;
  interviewCredits: number | null;
  isSubmitting: boolean;
  jdFacts: JdExtractionResult | null;
  questions: PreviewQuestionItem[];
  onTargetRoleChange: (value: string) => void;
  onTargetCompanyChange: (value: string) => void;
  onCustomInstructionsChange: (value: string) => void;
  onQuestionsChange: (questions: PreviewQuestionItem[]) => void;
  onBack: () => void;
  onConfirmStart: () => void;
}

export function InterviewPlanPreview({
  targetRole,
  targetCompany,
  difficulty,
  durationMinutes,
  roundFormat,
  mode,
  provider,
  customInstructions,
  isCodingOnly,
  isPremium,
  interviewCredits,
  isSubmitting,
  jdFacts,
  questions,
  onTargetRoleChange,
  onTargetCompanyChange,
  onCustomInstructionsChange,
  onQuestionsChange,
  onBack,
  onConfirmStart,
}: InterviewPlanPreviewProps) {
  const [newQuestionText, setNewQuestionText] = useState('');

  const handleQuestionEdit = (id: string, text: string) => {
    onQuestionsChange(
      questions.map((item) => (item.id === id ? { ...item, text } : item)),
    );
  };

  const handleQuestionRemove = (id: string) => {
    onQuestionsChange(questions.filter((item) => item.id !== id));
  };

  const handleAddQuestion = () => {
    const cleaned = newQuestionText.trim();
    if (!cleaned) return;
    onQuestionsChange([
      ...questions,
      {
        id: `custom_${Date.now()}`,
        category: 'Custom Question',
        text: cleaned,
        source: 'custom',
      },
    ]);
    setNewQuestionText('');
  };

  return (
    <section
      data-testid="interview-plan-preview"
      className="rounded-2xl border border-[#D93829]/40 bg-[#28201E] p-5 md:p-7 space-y-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-800 pb-4">
        <div className="space-y-1">
          <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-orange-400">
            Pre-Start Review &middot; 0 Credits Used Yet
          </p>
          <h2 className="text-lg font-bold text-stone-100">
            Review &amp; edit your interview plan
          </h2>
          <p className="text-xs text-stone-400">
            {isCodingOnly
              ? 'Confirm your coding IDE parameters before launching. No viva credit is consumed.'
              : isPremium
              ? 'No session has been created yet. Confirming starts your interview (Premium: unlimited credits).'
              : interviewCredits === null
              ? 'No session has been created yet. Confirming uses 1 interview credit (balance unavailable; verified on start).'
              : `No session has been created yet. Confirming uses 1 interview credit (${interviewCredits} remaining).`}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={onBack}
          disabled={isSubmitting}
          className="border-stone-700 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
        >
          <ArrowLeft className="mr-1.5 h-3.5 w-3.5" /> Back to edit
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="preview-target-role" className="text-xs font-medium text-stone-300">
            Target role
          </Label>
          <Input
            id="preview-target-role"
            value={targetRole}
            onChange={(event) => onTargetRoleChange(event.target.value)}
            className="border-stone-800 bg-stone-900 text-stone-100 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="preview-target-company" className="text-xs font-medium text-stone-300">
            Target company (optional)
          </Label>
          <Input
            id="preview-target-company"
            value={targetCompany}
            onChange={(event) => onTargetCompanyChange(event.target.value)}
            placeholder="Unknown / not specified"
            className="border-stone-800 bg-stone-900 text-stone-100 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-[11px] font-mono text-stone-300">
        <span className="rounded-md border border-stone-700 bg-stone-900 px-2.5 py-1 capitalize">
          Format: {roundFormat.replaceAll('_', ' ')}
        </span>
        <span className="rounded-md border border-stone-700 bg-stone-900 px-2.5 py-1 capitalize">
          Difficulty: {difficulty}
        </span>
        <span className="rounded-md border border-stone-700 bg-stone-900 px-2.5 py-1">
          Duration: {durationMinutes} min
        </span>
        <span className="rounded-md border border-stone-700 bg-stone-900 px-2.5 py-1 capitalize">
          Mode: {mode}
        </span>
        <span className="rounded-md border border-stone-700 bg-stone-900 px-2.5 py-1">
          Provider: {provider === 'ollama_local' ? 'Ollama (Local)' : 'Cloud API'}
        </span>
      </div>

      {jdFacts && <JdFactsPanel facts={jdFacts} />}

      {!isCodingOnly && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-stone-100">
              Editable question plan ({questions.length} questions)
            </h3>
            <span className="text-[11px] text-stone-400">
              Edit, remove, or add questions before starting.
            </span>
          </div>
          <div className="space-y-2">
            {questions.map((item, idx) => (
              <div
                key={item.id}
                className="flex items-start gap-2 rounded-xl border border-stone-800 bg-stone-950/60 p-3"
              >
                <span className="mt-2 font-mono text-[11px] text-stone-400 shrink-0">
                  Q{idx + 1}
                </span>
                <div className="flex-1 space-y-1">
                  <span className="text-[10px] font-medium uppercase tracking-wider text-orange-300">
                    {item.category}
                  </span>
                  <Textarea
                    rows={2}
                    aria-label={`Question ${idx + 1}`}
                    value={item.text}
                    onChange={(event) => handleQuestionEdit(item.id, event.target.value)}
                    className="border-stone-800 bg-stone-900 text-xs text-stone-100 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove question ${idx + 1}`}
                  onClick={() => handleQuestionRemove(item.id)}
                  className="mt-5 text-stone-400 hover:bg-stone-800 hover:text-red-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>

          <div className="flex gap-2">
            <Input
              value={newQuestionText}
              onChange={(event) => setNewQuestionText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  handleAddQuestion();
                }
              }}
              placeholder="Add a custom question to preview plan..."
              className="border-stone-800 bg-stone-900 text-xs text-stone-200 placeholder:text-stone-400 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
            />
            <Button
              type="button"
              variant="outline"
              onClick={handleAddQuestion}
              className="border-stone-700 bg-stone-900 text-xs text-stone-200 hover:bg-stone-800"
            >
              <Plus className="mr-1 h-3.5 w-3.5" /> Add
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="preview-custom-instructions" className="text-xs font-medium text-stone-300">
          Interviewer instructions (optional)
        </Label>
        <Textarea
          id="preview-custom-instructions"
          rows={3}
          value={customInstructions}
          onChange={(event) => onCustomInstructionsChange(event.target.value)}
          className="border-stone-800 bg-stone-900 text-xs text-stone-200 focus-visible:border-[#D93829] focus-visible:ring-[#D93829]"
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-800 pt-4">
        <Button
          type="button"
          variant="ghost"
          onClick={onBack}
          disabled={isSubmitting}
          className="text-xs text-stone-300 hover:bg-stone-800 hover:text-stone-100"
        >
          Cancel
        </Button>
        <Button
          type="button"
          data-testid="confirm-start-interview-button"
          disabled={isSubmitting || !targetRole.trim()}
          onClick={onConfirmStart}
          className="rounded-lg bg-[#D93829] px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C22F21] disabled:opacity-50"
        >
          {isSubmitting ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Play className="mr-2 h-4 w-4" />
          )}
          {isCodingOnly ? 'Confirm & Launch Coding IDE' : 'Confirm & Start Interview'}
        </Button>
      </div>
    </section>
  );
}
