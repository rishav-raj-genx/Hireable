# ConstructEd Setup & Provenance Baseline

## Source & Destination Provenance

- **Source Repository**: `https://github.com/rishav-raj-genx/Hireable-AI.git`
- **Source Default Branch**: `main`
- **Reviewed & Imported SHA**: `452492b745b25b4baa054cfe76abb36d1659c03f` (`feat: initial release of Hireable AI placement readiness & career intelligence platform`, `2026-12-14T09:12:19Z`)
- **Attribution / Earlier Team History**: `https://github.com/rishav-raj-genx/Hireable`
- **Dedicated Target Repository**: `https://github.com/rishav-raj-genx/Hireable-ED` (`https://github.com/rishav-raj-genx/Hireable-ED.git`, public, created empty)
- **Baseline Import Commit**: `32d1d051ca0443d07dbe16f6f960b0fb853cbe35` (`chore: import reviewed Hireable-AI baseline (452492b745b25b4baa054cfe76abb36d1659c03f)`)
- **Automatic Deployment Integrations Checked**: `hooks: []`, `deployments: []`, `environments: []` (no unintended auto-deploy webhooks or integrations attached to `rishav-raj-genx/Hireable-ED`).

## Toolchain & Install

- **Node.js**: `v24.19.0` (`/Users/apple/Library/pnpm/bin/node`, `fnm` lts-latest)
- **Package Manager**: `pnpm@11.24.0` (pinned in root `package.json` and `frontend-core/package.json`)
- **Install Command**:
  ```bash
  pnpm --dir frontend-core install --frozen-lockfile
  ```
  - Installed `615` packages from `frontend-core/pnpm-lock.yaml` (`lockfileVersion: '9.0'`).
  - No unrelated upgrades, package-manager conversions, live database connections, paid API calls, or broad environment syncs were performed.

## Verified Root & Frontend Scripts

Root `package.json` delegates to `frontend-core`:
- `dev` -> `pnpm --dir frontend-core dev` (`next dev`)
- `build` -> `pnpm --dir frontend-core build` (`next build`)
- `start` -> `pnpm --dir frontend-core start` (`next start`)
- `lint` -> `pnpm --dir frontend-core lint` (`next lint`)
- `typecheck` -> `pnpm --dir frontend-core typecheck` (`tsc --noEmit`)
- `test` -> `pnpm --dir frontend-core test` (`vitest run`)
- `start:all` -> `bash ./start-all.sh`
- `test:e2e` -> `bash ./run-e2e.sh`

## Phase A Verification Baseline

- **Vitest (`interview-history.test.ts`)**:
  ```bash
  pnpm --dir frontend-core exec vitest run tests/interview-history.test.ts
  ```
  Result: `1` test file passed, `4` tests passed.
- **TypeScript (`typecheck`)**:
  ```bash
  pnpm --dir frontend-core typecheck
  ```
  Result: `tsc --noEmit` exited with code `0` (0 errors, 0 import regressions).

## Phase D: isolated lesson and full-app boundary

The original setup documentation is preserved in [README.original.md](../../README.original.md). The current [README](../../README.md) leads with the downloadable offline lesson. See [Phase D validation](phase-d-validation.md) for the clean-install, test, browser and production-build evidence against the A3 baseline above.

The supported lesson regeneration path is:

```sh
pnpm --dir frontend-core install --frozen-lockfile
pnpm demo:build
pnpm demo:preview
```

Only `demo/Explain-It-Twice.html` is the committed generated release artifact. Deployable `index.html` and `.nojekyll` are staged outside the repository in a new temporary directory printed by the build. Build caches, dependencies, browser profiles and Next output are not release artifacts.

The lesson requires no provider configuration. The full app continues to require its existing Supabase configuration, role checks, Python services and relevant voice/LLM/job providers. The original stack runner is `./start-all.sh --install`; populate local configuration first and do not overwrite an existing `.env` or `.env.local`. No production service, account provisioning or backend data was exercised during the isolated lesson checks.
