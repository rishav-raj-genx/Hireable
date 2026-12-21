import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { generateSchedules, replaySchedule } from '../lib/constructed/engine';
import { createSeatAttempt } from '../lib/constructed/fixtures';

it('regenerates the six-row evaluation and failing trace against explicit engine assertions', () => {
  const { scenario, schedule } = createSeatAttempt();
  const orders = generateSchedules(scenario);
  const labels = orders.map(order => order.map(event =>
    `${event.request.actorId}${event.operation === 'read' ? 'r' : 'w'}`).join(' '));
  expect(labels).toEqual(['Ar Aw Br Bw', 'Ar Br Aw Bw', 'Ar Br Bw Aw', 'Br Ar Aw Bw', 'Br Ar Bw Aw', 'Br Bw Ar Aw']);
  const rows = orders.map(order => ['stale-write', 'refresh-display', 'conditional-ignore-result', 'conditional-confirm-success']
    .map(policy => {
      const replay = replaySchedule(scenario, order, order.length, policy as Parameters<typeof replaySchedule>[3]);
      return [replay.state.remaining, replay.state.confirmations.length, replay.warning !== null];
    }));
  const safe = [0, 1, false];
  const flawed = [0, 2, true];
  expect(rows).toEqual([
    [safe, safe, safe, safe], [flawed, flawed, flawed, safe],
    [flawed, flawed, flawed, safe], [flawed, flawed, flawed, safe],
    [flawed, flawed, flawed, safe], [safe, safe, safe, safe],
  ]);
  const trace = replaySchedule(scenario, schedule).transitions.map(step =>
    [step.readValue, step.after.remaining, step.after.confirmations.length, step.warning?.code ?? 'none']);
  expect(trace).toEqual([[1, 1, 0, 'none'], [1, 1, 0, 'none'], [1, 0, 1, 'none'], [1, 0, 2, 'capacity-mismatch']]);
  const block = [
    '<!-- engine-evidence:start -->',
    '| Order | Stale write | Refresh | Ignore result | Confirm success |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map((row, index) => `| ${labels[index]} | ${row.map(cell => cell.join(', ')).join(' | ')} |`),
    '', 'Failing trace (cached value, remaining, confirmations, warning), for Ar Br Aw Bw:',
    '', ...trace.map((step, index) => `- Event ${index + 1}: ${step.join(', ')}`),
    '<!-- engine-evidence:end -->',
  ].join('\n');
  const report = resolve(process.cwd(), '../docs/constructed/evaluation.md');
  const source = readFileSync(report, 'utf8');
  const region = /<!-- engine-evidence:start -->[\s\S]*?<!-- engine-evidence:end -->/u;
  expect(source).toMatch(region);
  if (process.env.UPDATE_EVALUATION === '1') writeFileSync(report, source.replace(region, block));
  expect(readFileSync(report, 'utf8').match(region)?.[0]).toBe(block);
});
