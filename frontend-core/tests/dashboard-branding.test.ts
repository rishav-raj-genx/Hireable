import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const dashboardSource = readFileSync(
  path.resolve(__dirname, '../app/(dashboard)/dashboard/page.tsx'),
  'utf8',
);

describe('Dashboard Quick Links branding', () => {
  it('describes the Applications card in Hireable terms, not a competitor name', () => {
    // Match the Applications entry by its label and read its description, tolerating reformatting.
    const match = dashboardSource.match(/label:\s*'Applications'[^}]*?description:\s*'([^']*)'/);
    expect(match?.[1]).toBe('Hireable ATS pipeline tracker');
  });

  it('does not name a competitor anywhere on the dashboard page', () => {
    expect(dashboardSource).not.toMatch(/internshala/i);
  });
});
