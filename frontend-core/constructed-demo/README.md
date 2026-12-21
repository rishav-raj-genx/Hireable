# Offline Explain it twice demo

From the repository root, regenerate the single-file release artifact:

```sh
pnpm --dir frontend-core demo:build
```

Open `demo/Explain-It-Twice.html` directly, or copy just that file anywhere and open it with networking disabled. No server, account, installation or neighbouring assets are needed by the reader. JavaScript is required for interaction; a `noscript` explanation covers the model and repair. Every replay has a text history alongside the visual lanes.

The build imports the shared `ExplainItTwice` component, its engine, fictional fixtures and scoped styles. The pinned existing esbuild dependency bundles React locally into a classic inline script and inlines all CSS. A hashed script content policy blocks network connections, external code, forms and base-URL changes. The build rejects dependencies outside the lesson, React and scheduler. It never loads environment files or app providers. No fonts, telemetry, Supabase, LiveKit, Next server code or app assets are included.

Each build also prints a fresh deployment directory under the operating system’s temporary directory, containing identical `index.html` and an empty `.nojekyll`. Deploy those two files together for a GitHub Pages project. All content is inline, so project subpaths need no URL rewriting. Temporary output is outside source control. No deployment is performed, and the existing Vercel app is independent.

For a small local HTTP preview:

```sh
pnpm --dir frontend-core demo:preview
```

Open http://127.0.0.1:4183/ or http://127.0.0.1:4183/example-project/. Stop with Ctrl+C. It serves the generated HTML without live-reload scripts or a Next server. The previous `prediction:build` and `prediction:preview` commands remain aliases for this packaging.

To repeat the real-browser offline check after building:

```sh
pnpm --dir frontend-core demo:smoke
```

This uses Node 22+ and a separate headless Google Chrome profile (macOS default path; set `CHROME_BIN` on other systems). It opens an isolated copied HTML via `file:`, disables networking through Chrome DevTools, shuffles the question, selects **Last-seat walkthrough**, commits a prediction and steps through all four replay events. It checks network-panel events, browser/CSP errors, hidden initial outcomes, keyboard prediction and replay, empty-input recovery, and touch replay at a mobile-emulated 360px viewport. It checks horizontal overflow at 360px and 1280px. A temporary proof directory holds JSON evidence, the downloaded-copy HTML and screenshots; the browser profile is removed. It also validates inline packaging, script hash, credential-shaped tokens and available local environment values without printing those values. These checks do not establish screen-reader usability or physical print pagination.

Keyboard check: Tab through the labelled controls, choose a confirmation outcome with the arrow keys, and type an explanation while leaving the count empty. Tab to Commit and press Enter. The error receives focus, the solution remains absent, and the previous choices stay intact. Shift+Tab back to the count, enter `0`, return to Commit and press Enter. The frozen response remains visible and focus moves to feedback. Also try “I’m unsure” with a question instead of a guess.

B3 was rechecked with the engine and contract tests: all six orders end at zero; four issue two confirmations and two issue one. The repaired policy issues exactly one in every order. These counts enumerate schedules, not probabilities.

```sh
pnpm --dir frontend-core test tests/constructed-prediction.test.ts tests/constructed-replay.test.ts tests/constructed-repair.test.ts tests/constructed-transfer.test.ts tests/constructed-engine.test.ts tests/constructed-contract.test.ts
pnpm --dir frontend-core typecheck
```

The component checks verify absent solution DOM, draft recovery, locked first responses, uncertainty and structured feedback. They do not certify real browser keyboard behaviour or screen-reader output. C1 originally lacked browser access. Phase D now covers keyboard prediction/replay and mobile touch/viewport checks; screen-reader testing remains manual.

## Replay proof (C2)

After commitment, the replay starts at step zero in manual mode. Next, Back, Restart replay, the six-order selector and optional Play automatically/Pause all use the same engine prefix. Original-order feedback is labelled separately from the selected-order comparison. Changing order resets only replay state; it keeps the first response frozen.

The replay component tests run the failing `A reads → B reads → A writes → B writes` order. At step three, inventory is zero with A confirmed and B pending. Step four adds B’s confirmation and the capacity warning. Back restores exactly step three, including history and comparison state. In the sequential `A reads → A writes → B reads → B writes` order, B reads zero and is rejected. Rewinding removes that rejection, then restores B’s unread state. Tests also check automatic playback, pause, manual interruption and schedule changes.

For visual checks, use 360px and 1280px viewports: confirm that the selector, wrapping controls, lanes and history stay within the page; enable reduced motion and repeat. No animation is used, and reduced-motion CSS also suppresses inherited transitions. Phase D now verifies these widths without horizontal overflow and replays using touch events at 360px in mobile emulation. This is not a physical-device or screen-reader test.

## Repair proof (C3)

Choose a proposed fix and select Test chosen fix. The comparison uses the investigation replay’s selected execution order for the original and chosen policy. Try all six orders shows both outcomes, a reason for each failure and buttons to inspect exact event traces. Inspecting an order selects it in the manual replay and opens both complete traces. The original prediction stays frozen. Changing the proposed fix clears the previous experiment until the new choice is tested.

`constructed-repair.test.ts` verifies the ignored-result counterexample: A reads, B reads, A updates, B updates; inventory remains zero, B’s update returns zero rows and commits no reservation change, yet B receives a second confirmation. Four of the six orders fail for this policy. The correct conditional-update policy yields zero remaining and exactly one confirmation in every row. The caller must inspect the returned row and wait for a successful commit. Optional native details show the SQL and its plain-language equivalent; no database is contacted.

The tests also inspect another failed row’s exact trace, check both rules against the same selected order and distinguish a serial-order pass from passing all six. Phase D adds browser keyboard prediction/replay and mobile touch replay; repair and transfer coverage remains in the component tests.

## Transfer proof (C4)

Select Try the library problem independently. The earlier lesson is unmounted while a fresh library explanation is written. After committing all three borrowing answers, both original explanations appear with identical four-criterion self-review rubrics. Each mark starts unscored; zero means reviewed and not demonstrated. Totals and the printable summary remain unavailable until both reviews are complete. A missed criterion selects one follow-up activity. No prose matching or AI grading is used, and scores never enter a placement report.

Start separate library attempt retains the completed response and its reviews in memory while starting a blank attempt with fresh marks. Repeated attempts are explicitly labelled practice after feedback, not independent assessments. Reset entire lesson clears every answer and restarts the current question. Refreshing clears answers and draws a new question. Only the last question ID is kept in session storage when available. Choose **Last-seat walkthrough** to repeat the recorded exercise.

Print learning summary calls the browser print dialog only on request. Local print CSS exposes a summary containing attempt numbers and structured rubric marks, omitting all free-text answers, reader names, transcripts and identifying fields. No export or persistence service is involved. The component tests check summary contents, its screen-hidden state with CSS processing enabled, and the user-initiated print call; they do not verify physical printer output or browser print pagination.

`constructed-transfer.test.ts` runs wrong seat prediction → failing replay → correct repair across six orders → independent library explanation → partial review with withheld totals → completed self-review → full reset. Additional cases cover empty-input recovery, the optional retry explanation, separate attempts, hidden earlier content and anonymous printing. Continue with D1 after Phase C.

## Single-file browser proof (D2)

On 2026-12-16, the generated artifact completed a full replay in fresh-profile headless Chrome with networking disabled, opened as an isolated `file:` copy without a dev server. The network event stream recorded the local document and zero remote service requests; there were no browser or CSP errors. The replay ended at zero seats with two confirmations and the capacity warning. Both 360px and 1280px layouts had no horizontal overflow. The bundle passed configuration-marker and credential-pattern checks; no eligible local environment values were available for direct comparison. `pnpm --dir frontend-core demo:smoke` regenerates the evidence rather than relying on this dated record.
