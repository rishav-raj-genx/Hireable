import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ReviewFindingsList } from '@/components/profile/review-findings-list';

describe('ReviewFindingsList', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders structured findings with path, uninspected badge, evidence, why it matters, fix, and retest', () => {
    render(
      React.createElement(ReviewFindingsList, {
        findings: [
          {
            path: 'api/.github/workflows',
            evidence: 'No .github directory found.',
            why_it_matters: 'CI prevents broken builds for Backend Engineer roles.',
            fix: 'Add api/.github/workflows/ci.yml running pytest.',
            retest: 'Push and re-run GET /review/github/alice.',
          },
          {
            path: 'uninspected',
            evidence: 'README check failed: 500.',
            why_it_matters: 'Documentation could not be verified.',
            fix: 'Retry after transient error clears.',
            retest: 'Re-run profile review.',
          },
        ],
        fallbackFixes: ['Legacy fix should not render when findings exist'],
      }),
    );

    expect(screen.getByText('api/.github/workflows')).toBeTruthy();
    expect(screen.getByText('No .github directory found.')).toBeTruthy();
    expect(screen.getByText('CI prevents broken builds for Backend Engineer roles.')).toBeTruthy();
    expect(screen.getByText('Add api/.github/workflows/ci.yml running pytest.')).toBeTruthy();
    expect(screen.getByText('Push and re-run GET /review/github/alice.')).toBeTruthy();
    expect(screen.getByText('uninspected')).toBeTruthy();
    expect(screen.queryByText('Legacy fix should not render when findings exist')).toBeNull();
  });

  it('falls back cleanly to legacy specific_fixes when structured findings are absent', () => {
    render(
      React.createElement(ReviewFindingsList, {
        fallbackFixes: ['Add quantified impact metrics to experience bullets.'],
      }),
    );
    expect(screen.getByText('Add quantified impact metrics to experience bullets.')).toBeTruthy();
  });
});
