# Phase D verification · 16 December 2026

## Baseline and scope

A3 is recorded in [setup.md](setup.md), committed at `38f59deda371807a6719dcc01ed40354dba25206`: four passing history tests and zero TypeScript errors. Phase C ends at `b8c5d2932bf1348bd79900eab0036fed567c610d`. Phase D adds optional results-screen practice, an offline artifact and its build/preview/browser tooling, and judge/setup documentation.

The [original README](../../README.original.md) preserves the pre-D wording and setup commands. Only two Markdown hard-breaks were rewritten from trailing spaces to `<br>` so the archived file passes whitespace checks. Reversing those two formatting changes reproduces the original SHA-256 `8bc468ae8e31e3333b9da33e23d2b6686fbfc767eb9cf84e3d4f819e38300c41`. Its historical deployment claims are retained as documentation, not newly verified service claims.

## One-pass check

The final pass ran in an isolated temporary checkout exported from the Phase C commit with the reviewed Phase D source overlaid. It began with no `node_modules`, build output or real environment files. It used Node `24.19.0`, pnpm `11.24.0`, the existing frozen lockfile and the existing pinned esbuild `0.27.2`. No dependency or lockfile upgrade was needed.

Run from the repository root in an equivalently clean checkout:

```sh
pnpm --dir frontend-core install --frozen-lockfile
pnpm --dir frontend-core test constructed interview
pnpm demo:build
pnpm typecheck
pnpm demo:smoke
NEXT_TELEMETRY_DISABLED=1 \
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:9 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=phase-d-public-build-placeholder \
SUPABASE_SERVICE_ROLE_KEY=phase-d-server-build-placeholder \
pnpm build
```

The placeholders above are deliberately non-secret build-only values, not usable credentials. Do not use them to configure a live app. The isolated build had no real environment files or provider credentials. `demo:smoke` needs installed Chrome (or `CHROME_BIN`) and Node 22+; it uses a fresh browser profile and removes that profile after checking.

| Gate | Observed result |
| --- | --- |
| Fresh dependency directory, frozen install | Passed; 617 packages installed from the existing pnpm store, including esbuild’s postinstall; no application configuration required |
| Constructed and interview tests | 13 files, 71 tests passed, including the original four history tests |
| Demo build | Passed; 19 allowlisted lesson/React/scheduler inputs; generated file matched the reviewed artifact byte-for-byte |
| Typecheck | Passed, zero errors, matching the A3 baseline |
| Offline browser smoke | Passed in Chrome `159.0.8154.59`, fresh profile, isolated copied `file:` HTML, browser network disabled |
| Next production build | Passed compilation, lint/type validation, page-data collection and generation of all 52 static pages; no checks bypassed |
| Diff hygiene | `git diff --check` passed |

The Next build emitted cache/performance warnings about large serialized strings; it did not fail. The full app uses `next/font/google` for Manrope and can require font network access during its build. The isolated lesson uses system fonts and has no such dependency.

## Observable browser proof

The browser check uses Chrome DevTools network events, keyboard events and touch events rather than direct DOM clicks for the verified path:

- Keyboard: Tab to the labelled count, type-ahead select “Only A”, type an explanation, submit with the count missing, and confirm the alert receives focus while the explanation survives and the solution stays hidden. Tab back, enter zero and commit; feedback receives focus. Tab to Next and press Enter through all four replay events.
- Outcome: zero seats remain, A and B both receive confirmation, and step four shows the capacity violation with text and an icon.
- Mobile: use a 360px mobile-emulated viewport with touch enabled. Tap Restart replay and all four Next steps, reaching the same warning. Both 360px and 1280px layouts have no horizontal overflow.
- Network/errors: the network-panel event stream contains only the local document, zero remote requests, and no browser/CSP errors. No server is running for this check.
- Packaging: no external scripts/styles, file modules, application configuration markers or credential-shaped tokens appear in the generated file. No eligible real local environment values were available for direct comparison. A separate rebuild with synthetic credential canaries was byte-identical and contained none of the canary values.

The reusable results fixtures verify completed live and demo paths, generic full-lesson access with empty transcripts, student-only topic matching, retained practice drafts on reopening, unchanged report objects, and preserved loading/missing/incomplete states. The C4 component scenario verifies prediction → correction → independent library explanation → self-review → reset, including anonymous user-requested printing.

Artifact SHA-256: `3f8dcd06eb000f6e8b0a641a1f4e3031c010bc00c77c780fa85aa0c566c7b9c3` (185,644 bytes). Root and GitHub-style project preview subpaths returned identical HTML. The generated deployment directory contained only identical `index.html` and empty `.nojekyll`, outside source control.

## Full-app setup limitations and validation boundary

The offline demo is working without any backend setup. The inherited full-app service requirements remain separate:

- Authenticated roles, reports and history need Supabase configuration, migrations and policies. No live Supabase operations or provisioning scripts were run.
- Voice needs its worker, LiveKit and configured speech/LLM providers; stored audio needs private storage. Coding evaluation needs the interview backend/runtime.
- Profile reviews, job discovery and deployment verification need their Python services and the relevant models, credentials or external sources. `uv` was available, and the three service lockfiles exist, but the Python environments and live provider flows were not started or certified in this phase.
- Ollama/SQLite service modes do not prove that the whole authenticated application works offline. The inherited Vercel deployment was not used as proof that the new lesson is deployed.

These are existing setup dependencies and untested integrations, not failures of the offline artifact. Middleware, auth rules, API contracts and existing tests were not changed. Physical-device checks, screen-reader output, print pagination and learner outcomes remain unmeasured; mobile evidence here is browser emulation, and prose is never automatically graded.

Only the reviewed standalone HTML is committed as generated build output. Next output, dependencies, browser evidence/profiles and temporary deployment files stay outside the commit. Existing staged import sanitizations are excluded from the Phase D commit and preserved in the working tree.
