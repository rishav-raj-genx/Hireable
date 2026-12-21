# Actual offline UI captures

**FICTIONAL DEMONSTRATION WALKTHROUGH — NOT STUDENT ANSWERS OR STUDY RESULTS.** These are real Chrome screenshots of the standalone synthetic demo; the entered answers are authored walkthrough material. No private accounts were opened. Reviews remain unscored. No learner outcomes have been measured.

![Before feedback, a fictional answer predicts zero seats and only A receiving confirmation.](01-predict-before-feedback.png)

![At step four, shared inventory is zero while A and B both have cached one and both receive confirmation; the capacity warning identifies two promises for one seat.](02-zero-seats-two-confirmations.png)

![At a 360-pixel viewport, the same capacity warning, stacked actor lanes and two confirmations remain readable without horizontal overflow.](03-narrow-replay-360px.png)

![The six-order table shows four flawed orders with zero seats and two confirmations, while all repaired orders end with zero seats and one confirmation.](04-repair-all-six-orders.png)

![Separate fictional seat and library explanations appear beside the four anchored self-review criteria, all still unscored.](05-library-transfer-self-review.png)

## Cover selection and F3 handoff

Use **02-zero-seats-two-confirmations.png** as the Devpost cover source: the contradiction, actor state and exact warning communicate the educational problem immediately. The table is better as supporting evidence; it requires more reading. Retain these original legible PNGs.

**F3 pending:** inspect the live Devpost form's actual cover dimensions, aspect ratio, file-size limit and preview crop. Adapt the source at that point; no dimensions are assumed here and no upload has been made. Prefer recapturing the real replay at the required viewport and framing the warning, both cached reads and both confirmations. If fitting requires padding, preserve the real UI without adding fabricated controls or results; inspect the live preview for readable text before upload. Do not shrink a tall capture until its text is unreadable.

## Reproduce and verify

From the root, after the README's frozen install, run `pnpm demo:capture`. Requires Node with WebSocket support and Chrome at the default macOS path, or set `CHROME_BIN`. The capture script uses a fresh profile, a copied local HTML file and disabled networking. It checks the visible six-row values, exact counterexample, narrow overflow, browser errors and remote requests before writing [capture-proof.json](capture-proof.json). It changes only form controls and navigation, never page content or styles to manufacture a state.

The artifact hash is recorded in that JSON and matches Phase D's artifact. The engine assertions are in [constructed-evaluation.test.ts](../../../frontend-core/tests/constructed-evaluation.test.ts). Run `pnpm --dir frontend-core test tests/constructed-evaluation.test.ts tests/constructed-engine.test.ts` to compare the displayed values with the generated report. Human inspection checked the five images for text readability and matching visible counts. Narrow evidence is browser emulation, not a physical-device claim. Capture dimensions in JSON describe clipped images; the narrow image retains the full viewport width.

Verification on 16 December 2026: the focused Vitest command passed eleven tests across the two named files; `node scripts/check-readme-links.mjs` resolved all fourteen local root README links, including its heading fragment; `git diff --check` passed. The link checker is reproducible and read-only. No deployment or upload was performed.
