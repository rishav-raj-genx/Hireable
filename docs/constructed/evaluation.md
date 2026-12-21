# Evaluation

## Software evidence and D3

Recorded Phase D revision: `6e2be1f1050722d38c3fc8164c1b34066aebeb16`. Its generated artifact is `demo/Explain-It-Twice.html`; historical verification is in [phase-d-validation.md](phase-d-validation.md). The README links the downloadable artifact, judge path, preserved original setup, attribution, isolated build commands and external service requirements. These are D3 navigation/setup checks, not evidence of learning. The inherited service integrations remain outside this evaluation.

Reproduce from the repository root with installed frozen-lockfile dependencies:

```sh
UPDATE_EVALUATION=1 pnpm --dir frontend-core test tests/constructed-evaluation.test.ts
pnpm --dir frontend-core test tests/constructed-evaluation.test.ts tests/constructed-engine.test.ts
pnpm demo:smoke
```

The first command generates the evidence below directly from the engine and asserts explicit expected outcomes before writing. The second regenerates in memory and fails if this report differs. `r` means read; `w` means write. Each cell is (final remaining, confirmations, capacity warning). Inputs: capacity one, two distinct requests, each reading before writing; source: `createSeatAttempt` and `generateSchedules`. Successful writes include commit. This is a simplified single-row simulation, not a database concurrency benchmark or retry-safety proof.

<!-- engine-evidence:start -->
| Order | Stale write | Refresh | Ignore result | Confirm success |
| --- | --- | --- | --- | --- |
| Ar Aw Br Bw | 0, 1, false | 0, 1, false | 0, 1, false | 0, 1, false |
| Ar Br Aw Bw | 0, 2, true | 0, 2, true | 0, 2, true | 0, 1, false |
| Ar Br Bw Aw | 0, 2, true | 0, 2, true | 0, 2, true | 0, 1, false |
| Br Ar Aw Bw | 0, 2, true | 0, 2, true | 0, 2, true | 0, 1, false |
| Br Ar Bw Aw | 0, 2, true | 0, 2, true | 0, 2, true | 0, 1, false |
| Br Bw Ar Aw | 0, 1, false | 0, 1, false | 0, 1, false | 0, 1, false |

Failing trace (cached value, remaining, confirmations, warning), for Ar Br Aw Bw:

- Event 1: 1, 1, 0, none
- Event 2: 1, 1, 0, none
- Event 3: 1, 0, 1, none
- Event 4: 1, 0, 2, capacity-mismatch
<!-- engine-evidence:end -->

The failing trace is a model invariant failure, deliberately asserted by the passing test **“first warns exactly when the second confirmation becomes visible”** in [constructed-engine.test.ts](../../frontend-core/tests/constructed-engine.test.ts). It is also checked by **“regenerates the six-row evaluation and failing trace against explicit engine assertions”** in [constructed-evaluation.test.ts](../../frontend-core/tests/constructed-evaluation.test.ts). The fourth event exposes two confirmations for capacity one despite zero remaining. Conditional writes with ignored results retain that failure. Confirming only a returned row after commit preserves capacity across all six orders. Four failing orders out of six are an enumeration, never an estimated probability of real execution.

## Current verification record

On 16 December 2026, `git show 6e2be1f:demo/Explain-It-Twice.html | shasum -a 256` and `shasum -a 256 demo/Explain-It-Twice.html` both returned `3f8dcd06eb000f6e8b0a641a1f4e3031c010bc00c77c780fa85aa0c566c7b9c3`. Thus the artifact opened by the smoke check is byte-identical to the recorded revision.

The commands above passed: generation test, then eleven tests across the evaluation and engine files (Vitest output). `pnpm typecheck` passed with no errors. `git diff --check` passed. These are current checks; the clean install and production-build results in the Phase D report are historical and were not repeated here.

`pnpm demo:smoke` opened a copied local HTML file in signed-out, fresh-profile Chrome with networking disabled. Its generated `proof.json` reports Chrome `159.0.8154.59`, keyboard prediction/replay and empty-input recovery passed, touch replay passed, no horizontal overflow at viewport widths 360 and 1280 pixels, zero remote service requests and no browser errors. It reproduced zero remaining and two confirmations. Source: `frontend-core/constructed-demo/smoke.mjs` and this run's temporary evidence directory `/var/folders/z6/n670bzvd7kvg7cd5cdn9d8rh0000gn/T/explain-it-twice-proof-gm4kuX` (regenerate with the smoke command; temporary evidence is not committed). No eligible local configuration values were available for comparison; packaging checks passed but do not certify arbitrary secret absence. Mobile evidence is emulation, not a physical-device or screen-reader evaluation.

## Human evidence boundary

No genuine pilot data was supplied. **No learner outcomes have been measured yet.** Actual sample size: zero. There are no paired learner scores or observed remaining misconceptions to report. All scenario prompts below are **FICTIONAL TASK MATERIALS, NOT STUDENT RESPONSES OR OBSERVED WALKTHROUGHS**. The planned pilot and software checks are sufficient to continue; they do not establish teaching effectiveness.

## Ready-to-use pilot protocol

Target sample: four consenting peers (planning target, not observed enrolment). Do not solicit participants as part of this work. If a peer independently agrees to take part, explain that participation is optional, stopping has no consequence, no names or contact details will be collected, and responses will only be scored locally. Obtain agreement before starting. Do not record audio, transcripts, identifiers or personal examples. Use temporary arbitrary row labels with no identity mapping. The app keeps answers in memory; do not export identifiable text.

Alternate order by session: seat then library; library then seat. Target allocation: two sessions per order. Use the question sheets below for both orders because the app's built-in transfer flow starts with seats. Keep the second sheet hidden until transfer. Do not show rubric anchors, example answers or transfer hints before both answers are committed.

1. Hand over the assigned first sheet. Ask for predicted final inventory, who is confirmed and a written causal explanation. Preserve that answer before tool use.
2. Open the offline repair lesson. Explain only its controls. The peer replays the failing order, tries refresh and conditional policies, and explains why their chosen repair works. In library-first order, explicitly map seats to copies and bookings to loans. Record that mapping as a protocol limitation.
3. Close the tool and hide the first sheet and notes. Hand over the other sheet. Ask for an unaided prediction, explanation and repair; do not coach. Preserve the second answer before revealing rubric anchors or self-review examples.
4. Score both independently with the same anchors below. Optionally have another consenting scorer review the anonymous responses; record disagreements and their resolution. Self-review and facilitator ratings must be labelled separately. Do not combine them with placement scores.
5. Ask which rule remains uncertain. Record only a de-identified misconception category, or “none identified”; do not invent a misconception. Clear page memory and discard raw response sheets after scoring unless separate consent permits anonymous retention.

### Standalone question sheets — fictional task materials

**Seat sheet.** One seat remains. Distinct users A and B each read availability once. The order is A reads, B reads, A writes, B writes. A positive cached read causes the caller to write cached count minus one and issue confirmation. Predict final count and confirmations. Explain the event sequence and capacity rule. Specify a safe atomic update and exactly when confirmation may be issued. Does refreshing the display solve the problem? Why?

**Library sheet.** One copy remains. Distinct borrowers X and Y each read availability once. The order is Y reads, X reads, Y writes, X writes. A positive cached read causes the caller to write cached count minus one and issue a loan confirmation. Predict final count and confirmations. Explain the event sequence and capacity rule. Specify a safe atomic update and exactly when confirmation may be issued. Does refreshing the display solve the problem? Why?

These parallel questions intentionally share structure. Changing context and actor order is a modest transfer demand, not proof of broad generalisation.

### Anchored human rubric

Each criterion earns one point when explicit and correct, otherwise zero; unscored stays blank. Total range zero–four is defined by these four criteria. The following are **FICTIONAL SCORING ANCHORS, NOT STUDENT ANSWERS**.

| Criterion | One-point anchor | Zero-point near miss |
| --- | --- | --- |
| Capacity rule | Confirmations plus remaining must equal initial capacity; cannot promise the same item twice | “The count must not be negative” alone |
| Interleaving | Both read one before either writes; stale writes overwrite with zero while both confirm | “There is a race” without the event mechanism |
| Atomic condition | Atomically decrement current inventory only when positive | Refresh then perform a separate unconditional write |
| Confirmation on success | Confirm only after a returned row and successful commit; zero rows means no reservation | Conditional update followed by unconditional confirmation |

### Results form — blank, no study results

Copy a row only for an actual consenting session. Record criterion vectors in rubric order and totals only once both are scored; missing is not zero. Do not enter names, dates of birth, contact details or verbatim personal material.

| Anonymous row | Order | Prior criterion vector / total | Unaided parallel vector / total | Scorer type | Remaining misconception category | Deviations / limitations |
| --- | --- | --- | --- | --- | --- | --- |
| — | — | — | — | — | — | — |

Report actual sample size and each paired result separately, including unchanged or worse results. Record incomplete sessions separately without imputing scores. Do not report a mean alone or claim a better second answer proves causality: practice, repeated structure, context familiarity, order, facilitator help, self-scoring and selection can explain differences. With a small convenience sample and no control group, causal effects and population generalisation remain unsupported.

Proposed delayed follow-up: after seven days (planning target), give an unaided parallel resource-allocation prompt without tool access and score with the same anchors. Record actual elapsed interval, attrition and remaining misconception categories; no identities or automatic recontact. Arrange any voluntary follow-up outside this artifact without collecting contact data here.
