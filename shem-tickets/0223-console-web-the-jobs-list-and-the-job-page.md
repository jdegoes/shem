---
id: 223
title: "Console web: the Jobs list and the job page (C29, C42)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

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

- Walk tests: canary, continue, abort, retry-the-rest, skip an undecodable
  target, a cross-connection continue.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
