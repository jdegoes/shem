---
id: 223
title: "Console web: the Jobs list and the job page (C29, C42)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Jobs lists every job; a job page shows its state (waiting for new code, canary,
running, paused, aborted, done) and each target's outcome: ok, defect again,
"undecodable" with Skip this target, "ran old code, requeued" up to its cap,
"ran, not retried", "not run (`ran: false`)"; with Continue at the canary,
Pause, Abort ("Nothing has run yet" when none ran), and Retry the ones not run.
Progress goes to a throttled live region. The chip and badge come from core.

## Expected

- The screens per G-UI §5.4.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #367.

## Plan

- After #189; needs #195, #266 and #196. Step 6 of the map's "Order to build"
  (C42) for the list; the job page's actions with step 7 (C29), first tested on
  a bulk cancel job (today's routes), the retry outcomes with #209 and the old
  code outcomes with #258.
- Degraded state: Without the job service the list shows the unsupported state
  with its reason.
- Terminal counterpart: #367.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #266 (the job service, `shem console serve`),
  #196 (toasts, undo and notifications).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  2, 7, 32, 42, 66.
- Map items: C29, C42 (`research/console-functionality.md`).
- Guide sections: "Jobs (§5.4)"; "5.4 Jobs (C29, C42)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-12-actors-marked.png`,
  `web-52-dialog-bulk.png`, `web-58-jobs.png`, `web-59-job-waiting.png`,
  `web-60-job-no-service.png`, `web-61-job-canary.png`,
  `web-62-job-running.png`, `web-63-job-done.png`,
  `web-64-job-ran-not-retried.png`, `web-106-apply-edits-then-retry.png`, and 50
  more in the map's trace for C29, C42.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

This ticket owns `test/unit/jobs.test.ts`, `test/integration/jobs.test.ts` and
`test/system/web/jobs.walk.ts`.

- **Unit** (`test/unit/`): `jobs.test.ts` (Story: each state (waiting for new
  code, canary, running, paused, aborted, done) and each target outcome (ok,
  defect again, "undecodable" with Skip this target recorded as "skipped
  (undecodable)" and left out of "Retry the N not run", "ran old code,
  requeued" up to the requeue cap, then "ran old code twice: needs you" and a
  pause naming the actor, "ok (old code)", "ran, not retried", "not run
  (`ran: false`)"); Abort reads "Nothing has run yet" when none ran; progress
  throttled to the live region; the chip and badge from the core; without the
  job service the list's unsupported state).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `jobs.test.ts`: with a job service, a bulk cancel job runs its
  canary, continues, pauses, aborts and retries the ones not run, each outcome
  matching Shem's store; an actor made undecodable by a Schema change pauses the
  job, and Skip this target goes on; without a job service the list shows the
  unsupported state.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `jobs.walk.ts`: canary, continue, abort, retry-the-rest, skip
  an undecodable target, a cross-connection continue. Use cases 2, 7, 32, 42 and
  66 run end to end in #269; the job chip, the Jobs badge and the tally are
  parity scenarios in #334.
- Lands with #209: `describe("retry outcomes")`; with #258: `describe("old
  code")` (requeued, the cap, "ok (old code)").
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
