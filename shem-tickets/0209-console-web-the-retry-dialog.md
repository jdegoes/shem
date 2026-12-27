---
id: 209
title: "Console web: the Retry dialog (C24)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [509, 512, 736, 742, 747, 784]
resolution: null
closed_by: null
---

## Problem

Retry re-invokes the method of a defect attempt, on the attempt's state or the
current one, with a preview that runs itself (and runs again on a new revision),
the purity guard on opening turns, the reach, and the requests the first run
made. Under a given key those are answered from the callees' tables (decision
818); for a keyless attempt they run again, listed as "went out, and will run
again" behind a typed key (the console's keyless-retry decision, which amends
818 (on the console branch in round 31, numbered when it lands on main)). On a
job's target the dialog names the job and offers it; the removal variant replays
through What-if. One job per target (decision 747): on a job's target "Retry
when a new version is deployed" becomes "Open j-0043". Memory has Retry and no
job (decision 736), and no "Retry anyway" (decision 747). The toast follows the
submitted retry by reading, never attaching.

## Expected

- The dialog per G-UI §4.6.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #205 (History, turn detail, links to a turn, export and
  import), #245 (retry a defect attempt, submitted, under the attempt's key),
  #214 (What-if and the reach), #222 (the bulk dialog and creating a job), #258
  (serve each actor's code revision).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  9, 49.
- Map items: C24 (`research/console-functionality.md`).
- Guide sections: "Retry dialog (§4.6)"; "4.6 Retry (C24)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-34-dialog-retry.png`,
  `web-103-retry-refused.png`, `web-128-retry-names-job.png`,
  `web-131-removal-turn.png`, `web-134-bulk-retry-marked.png`,
  `web-138-retry-current-result.png`, `web-143-job-after-abort.png`,
  `web-144-removal-edit-retry.png`, `web-145-removal-retry-replay.png`,
  `web-146-retry-purity-blocked.png`, and 23 more in the map's trace for C24.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests: on the attempt, on the current state, keyless, on a job's target,
  after a later-signal defect.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
