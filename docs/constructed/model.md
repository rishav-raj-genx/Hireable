# Deterministic reservation model

This is a simplified single-row model with two distinct users. Each actor reads once and attempts one write. The write event combines the update and commit; successful updates commit. Commit failures, rollback, multi-row transactions and retry handling are outside this model.

The default order is A reads, B reads, A writes, B writes. Both cache one. Stale writes produce zero remaining but two confirmations. Refreshing the display uses the same read events and leaves this failure possible.

The conditional modes model:

```sql
UPDATE slots SET remaining = remaining - 1 WHERE id = $1 AND remaining > 0 RETURNING id
```

The prior display read is advisory. A conditional write checks current inventory atomically. Ignoring a zero-row result can still issue two confirmations with nonnegative inventory. The correct policy confirms only after a returned row and successful commit. Zero rows means no reservation. `writeResult` records returned rows and whether a reservation change committed; false on a zero-row result means no reservation change committed.

Two users claiming an item are distinct requests. A retry reuses one request identity. A real retry-safe service needs a durable request identity and a consistent reservation transaction; the simulation supplies neither a database nor retry safety.

Four of six legal orders oversell in the flawed model. This describes enumerated orders, never a real-world probability. Actual scheduling need not distribute executions uniformly. All six orders preserve capacity under the correct policy.

Replay uses `replaySchedule(scenario, schedule, cursor, policy)`. Cursor counts executed events; zero resets. The schedule is identical across choices. Replaying a shorter prefix restores earlier state without undo mutations. Choices and learner-facing notes are exported from `lib/constructed/lesson.ts`. Everything remains serialisable and in memory, with no service calls or interview dependencies.

Proof command:

```sh
pnpm --dir frontend-core exec vitest run tests/constructed-contract.test.ts tests/constructed-engine.test.ts tests/interview-history.test.ts
```
