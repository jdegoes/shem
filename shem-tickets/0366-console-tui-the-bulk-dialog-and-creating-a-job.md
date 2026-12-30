---
id: 366
title: "Console TUI: the bulk dialog and creating a job (C29)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [746, 747, 777, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Bulk actions over marked rows (`Space`) or a query (`*`) become jobs: a frozen
target, a canary first, the typed count, the pace, who to notify, a gate, drift
refused, one job per target (decision 747), and a rerun answered with the first
job or refused until `--again` (decision 777). At 80×24 the dialog cannot show
the whole target: it shows the target query and the first ten rows in a
`scrollbox`, the typed count field last, as use case 68 reads it. The model is
ticket 222's core Logic.

## Expected

- The dialog per G-UI §5.4 for every bulk action (retry, cancel, rewind, patch,
  fork, hold, resume, resend) as a terminal view of #222's Logic, readable whole
  at 80×24 by scrolling, the count typed before Create job.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #222 (the bulk
  Logic), #352 (the dialog frame) and #345 (the Actors list). The job service
  (#266) is a gain, below.
- The map's "Order to build" (`research/console-functionality.md`): step 7
  (writes: C29 last).
- Web counterpart: #222. The Logic is #222's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #266: without the job service the dialog says "This job
  will pause until the job service runs".
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 7, 14, 40, 41.
- Part of #187 (the umbrella).
- Map items: C29 (`research/console-functionality.md`).
- Guide sections: "Bulk and job dialog (§5.4)"; "5.4 Jobs (C29, C42)"; "The
  frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `09-dialog-bulk.txt`,
  `82-job-confirm.txt`, `137-job-created.txt`, `141-bulk-retry-marked.txt`,
  `143-bulk-cancel-marked.txt`, `222-bulk-hold-marked.txt`, and 60 more in the
  map's trace for C29.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/bulk.play.ts` (`OpenTuiPlay`, FFI-free): Create job
  stays disabled until the typed count matches; a second job on the same target
  reads "Open j-0043"; one dialog model per bulk action (retry, cancel, rewind,
  patch, fork, hold, resume, resend), each with its target query, the canary,
  the pace, the gate and the drift refusal; without the job service the dialog
  says "This job will pause until the job service runs"; and
  `test/unit/tui/layout-bulk.test.ts` (pure, over `src/tui/layout.ts`): at
  80×24 the target query, the first ten rows and the typed count field fit, the
  count last.
- **Integration:** `test/integration/tui/bulk.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: without the job service the dialog names the pause and makes
  nothing. The gain's test, "job service" (Create job over the shop's 23 defects
  makes one job in the job service against the throwaway app; the same command
  again answers with the first job, and after W is refused until `--again`),
  lands with #266 as a `describe` block here; each action's own write is tested
  in its single-actor ticket.
- **System:** `test/system/tui/bulk.frames.ts` on Bun (#333): the bulk dialog,
  job confirm and job created frames at 80×24 and 140 columns against
  `09-dialog-bulk.txt`, `82-job-confirm.txt` and `137-job-created.txt`, the
  dialog read whole at 80×24 by scrolling; a parity scenario for the target
  count (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
