# Explain it twice — judge guide

The [platform walkthrough](platform/README.md) shows how profile reviews, mock interviews and coding practice lead to this lesson. For the new ConstructEd work, start with the offline activity below.

A learner can predict the final count correctly while missing an extra promise. This lesson makes that mistake visible through prediction, replay, repair and a separate explanation.

**Open the [actual standalone HTML](../../demo/Explain-It-Twice.html)**: download the file and open it with JavaScript enabled. No server, login, microphone, key or network is required. The following is a **fictional demonstration walkthrough, not learner evidence**. Suggested navigation budget: under two minutes; thoughtful independent writing can take longer.

Choose **Last-seat walkthrough** at the top to open the seat and library example from the video. The updated lesson otherwise starts with a random scenario from the 50-question bank.

| Target elapsed time | Action and expected evidence |
| --- | --- |
| 0–20 seconds | Predict `0`, choose **Only A**, and write “FICTIONAL WALKTHROUGH: one seat should mean only one confirmation.” Press **Commit first response**. This deliberately mistaken answer is frozen before feedback. |
| 20–45 seconds | Press **Next** four times. The order is A reads, B reads, A writes, B writes. Both cache `1`; both write `0`. At step four, **2 confirmations + 0 remaining differs from capacity 1**. Both confirmations are listed. |
| 45–75 seconds | Under **Which fix protects the promise?**, choose **Confirm only after a successful conditional update and commit**, then **Test chosen fix** and **Try all six orders**. Every repaired row is `0 / 1`; four original rows are `0 / 2`, the two serial rows `0 / 1`. These orders are enumerated, not execution probabilities. |
| 75–115 seconds | Choose **Try the library problem independently**. Before revealing examples, answer all three borrowing questions in your own words; commit the library explanation. The separate attempt appears beside the frozen seat answer with the same four rubric criteria. **Unscored** differs from zero; this is human self-review, not an AI grade. |

The atomic condition checks current inventory and decrements only if positive; confirmation follows a returned row and successful commit. Ignoring a zero-row result still makes false promises. The model contains one resource, two distinct requests and successful commits; it does not implement a database, failed commits, multi-row transactions or durable retry handling.

**Product integration boundary:** completed interview-results practice is code-tested (live-style and demo fixtures), as recorded in [Phase D verification](phase-d-validation.md). Authenticated full-stack access has not been demonstrated here. Use the standalone path above; do not present an unavailable production deployment. Original service setup remains linked in the [README](../../README.md).

**Evidence:** [six-row engine comparison and pilot protocol](evaluation.md), [real UI capture gallery](media/README.md), and [capture assertions](media/capture-proof.json). All screenshot answers are fictional; no learner outcomes have been measured. Reproduce with installed frozen-lockfile dependencies:

```sh
pnpm --dir frontend-core demo:capture
pnpm --dir frontend-core test tests/constructed-evaluation.test.ts tests/constructed-engine.test.ts
node scripts/check-readme-links.mjs
```
