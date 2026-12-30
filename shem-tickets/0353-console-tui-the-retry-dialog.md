---
id: 353
title: "Console TUI: the Retry dialog (C24)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [509, 512, 736, 742, 747, 784, 822, 915, 916]
resolution: null
closed_by: null
---

## Problem

The Retry dialog (C24) (`research/console-interaction-guide.md`, "Retry dialog
(§4.6)"; "4.6 Retry (C24)") is built for the web (#209) over core models both
hosts draw. The terminal needs its own view of it: the fields, previews and
bands laid out at 80×24 and 140 columns, its keys, and the page behind it kept
drawn. A retry is submitted, not called (S4); the dialog's choices depend on the
job its target belongs to (a job's canary is opened through its job) and on what
a What-if preview says.

## Expected

- The dialog over #209's Logic, per the guide, on both connection kinds (local
  and production).
- The dialog sits in #352's terminal dialog frame (focus trapped, `esc close`,
  `Tab` between fields and buttons, `y` copy as command, the stale note and `R`,
  the refusals and the typed confirmation of the guide's "Confirmation" table).
- The submitted retry followed from the command line and the attempt band, with
  Cancel r-…; a keyless attempt's list of what runs again behind a typed key
  (decision 822).

## Plan

- After #352 and #347; needs #209 (Retry's Logic), #349 (History, where an
  attempt is retried) and #358 (What-if, whose passing preview Retry needs,
  decision 860).
- Gains with (works without, and adds what each brings when it lands): #245
  (retry a defect attempt, submitted, under the attempt's key; until then `r`
  shows disabled with the reason "S4 not served"), #258 (serve each actor's code
  revision; until then the version gate is the typed "Retry anyway", as the
  map's C24 says).
- The retry job (Open the job, retry on the next version) lands with #366 (the
  bulk dialog, C29, last in step 7).
- Step 7 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #209; it owns the Logic, and this ticket is its terminal
  view.
- Map items: C24 (`research/console-functionality.md`).
- Guide sections: "Retry dialog (§4.6)"; "4.6 Retry (C24)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  9, 49, 57.
- TUI mock frames (`console/mocks/tui/frames/`): `60-retry.txt`,
  `21-removal-retry-replay.txt`, `24-abort-running-retry.txt`,
  `123-retry-refused.txt`, `124-timer-defect.txt`, `141-bulk-retry-marked.txt`,
  and the rest of the map's trace for C24.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/retry.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `r` opens it on an attempt and on a list row, its choices, the What-if line,
  `w` for Why, Cancel on a submitted retry, a keyless attempt's list behind a
  typed key (decision 822); with the capability map lacking S4, `r` shows
  disabled with its reason; without S17, the typed "Retry anyway".
- **Integration:** `test/integration/tui/retry.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - before #245: on the fixture `r` is disabled with the reason from the
    capability map, and no request leaves;
  - with #245, as `describe("submitted retry")` landing with it: retrying a
    defect attempt after v15 submits it under the attempt's key, the console
    follows it without attaching, and a second `r` answers "Already running";
  - with #258, as `describe("version gate")`: the gate reads the revision;
  - with #366, as `describe("retry job")`: Open the job makes one job.
- **System:** `test/system/tui/retry.frames.ts` (the real TUI on Bun under a
  pty, per #333): the disabled `r` with its reason, then the dialog on o-48213
  (canary of j-0043) refused, running and done with #245, at 80×24 and 140
  columns. Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Retry dialog (C24), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
