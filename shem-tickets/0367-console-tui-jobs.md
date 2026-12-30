---
id: 367
title: "Console TUI: Jobs (C29, C42)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:jobs` lists every job; a job page shows its state (waiting for new code,
canary, running, paused, aborted, done) and each target's outcome: ok, defect
again, "undecodable" with Skip this target (recorded "skipped (undecodable)",
not counted in "Retry the N not run"), "ran old code, requeued" after a defect
up to the requeue cap (a setting, default 2; past it "ran old code twice: needs
you" pauses the job), "ran, not retried" and "not run (`ran: false`)"; with
Continue at the canary, Pause (`p`), Abort and Retry the ones not run (G-UI
§5.4). The running job's progress sits in the header's last row on every screen;
a notification comes as the terminal bell and a command-line message, never
taking focus. The job service is #266's and the model the core Logic of ticket
223.

## Expected

- The Jobs list and job page per G-UI §5.4 as terminal views of #223's Logic,
  the header's job progress and the bell from #342.
- After a dropped connection, reconnecting shows the job that was made, so no
  second job is created (use case 57).
- Every target outcome above drawn with its glyph and word, an undecodable
  target pausing the job as a failed canary does, Skip this target and Continue
  (a secondary button until the state decodes) as its buttons (use case 42).
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #223 (the Jobs
  Logic) and #342 (toasts and notifications). The job service (#266) is a gain,
  below: without it the screen shows its marked state.
- The map's "Order to build" (`research/console-functionality.md`): step 6
  (diagnosis: C42) and 7 (writes: C29).
- Web counterpart: #223. The Logic is #223's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #266: without it Jobs shows "no job service"
  (`83-jobs-noservice.txt`) and how to start it; #258 (serve each actor's code
  revision): without it no outcome reads "ran old code", and the job page says
  the revision is not checked.
- Owns `test/system/tui/jobs.frames.ts` (decision 916); #266's own system
  tier is its core harness file, not this one.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 2, 7, 32, 42, 57, 66.
- Part of #187 (the umbrella).
- Map items: C29, C42 (`research/console-functionality.md`).
- Guide sections: "Jobs (§5.4)"; "5.4 Jobs (C29, C42)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `83-jobs-noservice.txt`,
  `84-jobs-waiting.txt`, `86-canary.txt`, `87-jobs-done.txt`,
  `138-job-running.txt`, `171-job-aborted-running.txt`, and 60 more in the map's
  trace for C29, C42.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/jobs.play.ts` (`OpenTuiPlay`, FFI-free): the job
  page's state words and every outcome's glyph and word (ok, defect again,
  undecodable, skipped (undecodable), ran old code, requeued, ran old code
  twice: needs you, ran, not retried, not run); `p` pauses the job, not the
  view; Continue at the canary needs no second confirmation; an undecodable
  target pauses the job and offers Skip this target and Continue; past the
  requeue cap (2, and a setting of 1) the job pauses; the header's progress
  line; without the job service the "no job service" state.
- **Integration:** `test/integration/tui/jobs.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: without the job service the screen shows its state and how to
  start it. The gain's tests land with #266 as `describe` blocks here: "run" (a
  job made against the throwaway app runs through its canary and the rest;
  Pause stops it between targets; Abort before any ran reads "Nothing has run
  yet"; a client that reconnects mid-creation finds the one job), and
  "undecodable" (the test reloads the throwaway app with a module whose state
  Schema the target's snapshot no longer decodes: the job pauses, Skip this
  target records "skipped (undecodable)" and Retry the N not run leaves it
  out). "Old code" (a target whose revision read after its retry is old is
  requeued, then needs you past the cap) lands with #258.
- **System:** `test/system/tui/jobs.frames.ts` on Bun (#333): the no-service
  frame today; with #266 the waiting, canary, running, done, aborted and
  undecodable frames at 80×24 and 140 columns against `84-jobs-waiting.txt`,
  `86-canary.txt` and `87-jobs-done.txt`; a parity scenario for the job's tally
  (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
