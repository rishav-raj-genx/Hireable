# Phase E release verification

Release parent: `6e2be1f1050722d38c3fc8164c1b34066aebeb16` on `main`. This release contains evaluation evidence, synthetic-demo captures, capture/link tooling, judge guidance, project story and an optional recording script. Pre-existing staged import sanitizations and the untracked planning file `prompts.md` are outside the release.

Verification is performed against a clean export of the selected release tree, without real environment files or existing dependencies. Results are recorded below after the checks complete. The previous Phase D production-build result remains historical; Phase E does not certify live service integrations.

## Current clean-copy proof — 16 December 2026

A temporary Git index selected only the release paths, and `git archive` exported that tree into an empty directory. The export had no real environment files or dependency directory. The normal working index was left intact. Checks from that export:

| Command / check | Observed result |
| --- | --- |
| `pnpm --dir frontend-core install --frozen-lockfile` | Passed using the existing lockfile and pnpm 11.24.0 |
| `node scripts/check-readme-links.mjs` | All 16 local root README links resolved, including the original setup heading fragment |
| `pnpm --dir frontend-core test constructed interview` | 14 files, 72 tests passed, including engine-generated report assertions and existing history/results checks |
| `pnpm demo:build` | Passed; 19 allowlisted lesson/React/scheduler inputs |
| Compare rebuilt HTML with reviewed working artifact | Byte-identical; SHA-256 `3f8dcd06eb000f6e8b0a641a1f4e3031c010bc00c77c780fa85aa0c566c7b9c3` |
| `pnpm typecheck` | Passed with no TypeScript errors |
| `pnpm demo:smoke` | Passed: fresh-profile signed-out Chrome opened a copied local HTML file offline, completed keyboard and touch replay, reproduced zero remaining and two confirmations, and observed zero remote service requests |
| Release diff review and `git diff --check` | Passed; no lesson runtime, auth/API contracts, dependencies or lockfile changed in this release |

The README judge path resolves to the actual standalone HTML in the clean export. The smoke script opens that file through `file:`, without the dev server, then follows prediction → commit → four replay events. It checks narrow and desktop layout as browser emulation. Screenshots and the complete repair/transfer interaction were captured separately with `pnpm demo:capture`; [capture-proof.json](media/capture-proof.json) records the matching artifact hash and visible six-row outcomes.

Temporary command output is in `/var/folders/z6/n670bzvd7kvg7cd5cdn9d8rh0000gn/T/hireable-phase-e-eaerymue/verification.log`; browser proof is in `/var/folders/z6/n670bzvd7kvg7cd5cdn9d8rh0000gn/T/explain-it-twice-proof-Qw18ux/proof.json`. These paths are local reproducibility aids, not durable published evidence; the commands above regenerate the checks.

## Demonstrated, optional and live-only boundaries

Demonstrated: the offline lesson, exact counterexample, engine-asserted schedule comparison, separate fictional library response, unscored human rubric, readable captures and clean-copy regeneration. Existing results entry is fixture-tested; no authenticated service flow was staged.

Optional: the [85-second recording script](demo-script.md) is a planned script only. No footage was recorded or requested. Genuine consent-based pilot data, delayed follow-up, physical-device and screen-reader checks remain pending; no learner outcomes have been measured.

Live-only: the Devpost form has not been opened, filled or submitted in Phase E. Its field limits, cover dimensions and any recording requirement must be checked in F3. No cover upload, private form data, email, credentials or receipts are included. The full app requires its existing Supabase and provider configuration; Phase E does not verify those services or the inherited Vercel deployment.

Publication target verified through authenticated GitHub metadata: public repository `rishav-raj-genx/Hireable-ED`, URL `https://github.com/rishav-raj-genx/Hireable-ED`, default branch `main`. The release is pushed to that branch; the final response records the actual push outcome and release commit after remote verification.
