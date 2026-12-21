import type { RubricItem, RubricItemId, RubricReview } from '../../lib/constructed/types';

export const emptyReview: RubricReview = {
  'capacity-rule': null, interleaving: null, 'atomic-condition': null, 'confirmation-on-success': null,
};

export const reviewItems: readonly RubricItem[] = [
  { id: 'capacity-rule', criterion: 'Identify the capacity rule',
    example: 'One available item permits at most one successful reservation.', nearMiss: 'The final count should be zero.' },
  { id: 'interleaving', criterion: 'Explain the interleaving',
    example: 'Both requests read one before either writes, then both use their saved value.', nearMiss: 'There is a race condition.' },
  { id: 'atomic-condition', criterion: 'Specify an atomic condition',
    example: 'Check current availability and reduce it in one atomic conditional update.', nearMiss: 'Refresh the display or just wrap the old steps in a transaction.' },
  { id: 'confirmation-on-success', criterion: 'Link confirmation to a successful change',
    example: 'Confirm only after a returned row and successful commit; reject a zero-row result.', nearMiss: 'Use a conditional update but confirm everyone who saw availability.' },
];

export const followUps: Readonly<Record<RubricItemId, string>> = {
  'capacity-rule': 'Write an equation connecting available items, remaining items and successful reservations.',
  interleaving: 'Draw two requests reading the same count before either writes, then explain each promise.',
  'atomic-condition': 'Write one rule that checks the current count and changes it as one indivisible operation.',
  'confirmation-on-success': 'Trace a zero-row update and explain why its caller must not receive confirmation.',
};

export function reviewComplete(review: RubricReview): boolean {
  return reviewItems.every(item => review[item.id] !== null);
}

export function reviewTotal(review: RubricReview): number {
  return reviewItems.reduce((total, item) => total + (review[item.id] ?? 0), 0);
}
