# Hireable — Explain It Twice

Hireable reviews profiles and runs mock interviews. When “I used transactions” falls short, Explain It Twice lets students fix a double booking and explain it again at a library desk.

## Inspiration

“I used transactions.” That answer sounds reassuring until you ask why two people got the last seat. The count is zero, which looks right. The second confirmation is the clue.

We built Hireable to help students prepare for placements. For ConstructEd 2026 we wanted the next step after interview feedback to be something a learner could actually try.

## What it does

Hireable brings résumé analysis, LinkedIn rewrite suggestions, GitHub checks, LeetCode practice metrics and project scores into a readiness plan. Students can match roles to skills, track applications and customise mock interviews by role, topics, difficulty, duration and instructions. A text interview can ask for more detail. A coding round lets the student run a solution against test cases.

Our new **Explain It Twice** lesson starts with a follow-up question on a completed interview report. Does putting each booking in a transaction guarantee just one confirmation?

1. Predict the final count and who gets a seat. Commit an explanation before seeing the trace.
2. Step through two reads and two writes. Both requests remember one seat. Both write zero and send a confirmation.
3. Test a repair against every legal order in this model. An atomic update protects inventory. The app must also check that a row changed and the transaction committed before it promises a seat.
4. Move to a library with one copy left. Explain the risk, the fix and what each reader should hear. Compare the two original answers with the same four criteria.

## Technical implementation

The existing platform uses Next.js, React and Python services for profile reviews and interviews. The new TypeScript engine tracks saved reads, inventory and confirmations separately. A topic hint can suggest a starting question without copying interview text into the lesson. React renders the same activity on the results page and in a single offline HTML file bundled with esbuild. Answers stay in page memory. Human self-review never changes placement scores.

## What was hard

A correct count can hide a broken promise. We kept a tempting partial fix in the experiment so learners can see how checking inventory still fails if the app ignores the result and confirms everyone.

## Accomplishments

The original rule overconfirms in four of six possible orders. The repaired rule gives one confirmation in all six. These are exhaustive checks for two requests and one resource. The offline lesson works without an account or API key, and the second explanation stays independent until the learner commits it.

## Try it

Open [Hireable-ED](https://github.com/rishav-raj-genx/Hireable-ED), download Explain-It-Twice.html and open it in a browser. The [project gallery](https://github.com/rishav-raj-genx/Hireable-ED/blob/main/docs/constructed/platform/README.md) explains the recording. It uses a local demo interface, fictional examples, saved model reviews, a live text exchange and a prepared coding solution. The full platform requires configured services.

## What's next

We have not measured learning outcomes. A consent-based pilot will compare explanations and ask for another unaided explanation after a delay.

## Credits

The earlier [Hireable](https://github.com/rishav-raj-genx/Hireable) team built the placement platform. Credit goes to rishav-raj-genx, Divyanshgupta2580, Riturajsinha04, yogeshkumarrudra and Rewaskc02-lang. This edition adds the lesson, the results-page entry, offline packaging and evaluation materials. OpenAI Codex assisted development, documentation and verification. The local walkthrough uses Qwen for sample reviews and Kokoro for narration.

## Release notes and attribution

The platform was imported from [Hireable-AI at 452492b](https://github.com/rishav-raj-genx/Hireable-AI/tree/452492b745b25b4baa054cfe76abb36d1659c03f). See the [original setup](../../README.original.md), [source credits](../../README.md), [integration checks](phase-d-validation.md) and [release evidence](release-e.md). The [offline lesson](../../demo/Explain-It-Twice.html) is the judge path. The hosted deployment and signed-in voice workflow have not been verified here.

The [engine comparison and pilot protocol](evaluation.md) describe the model and its limits. The simulation assumes successful commits. Rollback, multi-row transactions and durable retries are outside its scope. The [lesson gallery](media/README.md) includes the six-order table and a narrow viewport. Physical-device and screen-reader checks remain open.
