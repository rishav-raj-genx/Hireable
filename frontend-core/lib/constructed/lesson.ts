import type { RepairChoice } from './types';

export const repairChoices: readonly RepairChoice[] = [
  {
    policy: 'refresh-display',
    label: 'Refresh the display before booking',
    explanation: 'Each display read can still become stale before its write. Refreshing the screen does not protect the booking rule.',
  },
  {
    policy: 'conditional-ignore-result',
    label: 'Make the update conditional but ignore failure',
    explanation: 'The database protects the count, but a caller who saw availability still confirms even when the update returns no row.',
  },
  {
    policy: 'conditional-confirm-success',
    label: 'Confirm only after a successful conditional update and commit',
    explanation: 'The display read is advisory. Atomically check current availability and decrement it; confirm only after a returned row and successful commit. Zero rows means no reservation.',
  },
];

export const lessonNotes = {
  scope: 'Simplified single-row model with two distinct users. Each write event includes the update and commit; successful changes commit. Commit failures, rollback and multiple rows are outside this simulation.',
  sql: 'UPDATE slots SET remaining = remaining - 1 WHERE id = $1 AND remaining > 0 RETURNING id',
  retries: 'Two users claiming the last item are different requests. A retry repeats the same request identity. A real retry-safe service also needs a durable request identity and a consistent reservation transaction; this model does not implement retry safety.',
  enumeration: 'Four of six legal event orders oversell in the flawed model. These are enumerated orders, never a real-world probability: real scheduling does not select these orders uniformly.',
} as const;
