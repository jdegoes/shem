---
id: 226
title: "Console web: Checks (C21)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [509, 512, 747, 784, 818]
resolution: null
closed_by: null
---

## Problem

Checks are named rules with a severity, a count, matches and fixes (Explain; a
job; What-if and Edit for a request defect; a proposed hold after N failures in
a row), their bounds changed or turned off, their definitions shared through the
project file. On Golem and Cloudflare they refresh by hand or on a capped
interval and say when they last ran (C11). Round 30 found the mock offering a
job on a connection with none, and story values on an empty match.

## Expected

- The screen and a check's page per G-UI §7, fixes per connection, the empty
  state.
- One job per target (decision 747): a fix whose targets a job holds reads "Open
  j-0043".

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #199 (the query language), #200 (the Actors
  list, saved views and the cost notice), #277 (the checks engine).
- Gains with (works without, and adds what each brings when it lands): #222 (the
  bulk dialog and creating a job), #250 (actor status, with the code revision),
  #240 (a turn journal on `shem dev`), #258 (serve each actor's code revision),
  #229 (Explain), #201 (aggregates and defects by cause).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  61, 74.
- Map items: C21 (`research/console-functionality.md`).
- Guide sections: "Checks (§7)"; "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-71-checks.png`,
  `web-72-check-defect.png`, `web-107-calls-resend-gone.png`,
  `web-116-after-fix-overview.png`, `web-120-oncall-start.png`,
  `web-196-checks-unanswered.png`, `web-266-defects-by-cause.png`,
  `web-294-check-fix-open-job.png`, `web-305-check-fix-job-cluster.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests: matches, none, local, Golem's manual refresh.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
