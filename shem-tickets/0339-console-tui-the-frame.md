---
id: 339
title: "Console TUI: the frame (header, breadcrumb, drill-down stack, command line, split)"
state: closed
kind: feature
area: [console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916, 964]
resolution: fixed
closed_by: null
---

## Problem

The guide's terminal frame (`research/console-interaction-guide.md`, "The
frame", "TUI") differs from the web's (#195): a two-row header (connection,
provider, version, the lock when writes are off, the live word, the failing
checks, the five most useful keys of the focused view, a running job's
progress); a breadcrumb row (`shop › order › o-48213 › History`); one view at a
time as a drill-down stack (`Enter` in, `Esc` out), list and detail side by side
at 140 columns or more (`o` toggles); a command line on the bottom row (`:`,
`/`, messages, errors); and an agent pane as the bottom third, or the right
third at 140 columns or more.

## Expected

- The frame as specified, on `RouterStack`, from the same core route union and
  frame model as the web (the job chip and the Jobs badge from `F.jobChip` and
  `F.jobBadge`'s core counterparts).
- The header's keys come from the focused view's entry in the core key table,
  never written in the frame.
- The split at 140 columns, `o` for full width or split, and the agent pane's
  slot (#371 fills it); `Tab` moves focus to the next panel, the agent pane
  included, when no input has focus.

## Plan

- After #336 and #338; needs #195 (the frame's core models and the route
  union), #275 (live data for the header's live word and counts).
- A running job's progress in the header comes with #266 (the job service, step
  6), and the failing checks with #277 (the checks engine, step 6): until then
  the header shows the defect count from the actor list and no check or job
  slot.
- Step 2 of the map's "Order to build": every screen sits in it.
- Web counterpart: #195.
- Map items: C38, C40, C41 (`research/console-functionality.md`).
- Guide sections: "The frame" ("TUI"); "Focus and Esc"
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `36-overview.txt`,
  `38-actors.txt`, `42-state-tree.txt`, `113-narrow-actors.txt`,
  `114-narrow-detail.txt`, `115-minimum.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

- Gains with (works without, and adds what each brings when it lands):
  #253 (its route names the provider) and #258 (the running revision, the
  code version) in the header; #277's failing checks; #250's status for
  the defect count; #266's job progress (the slot is drawn from
  `jobChip` once a job service answers); #371 fills the agent's pane.

## Done when

- **Unit:**
  - `test/unit/tui/layout.test.ts` (pure, on Node; it owns the tests of
    `src/tui/layout.ts`, decision 916): at each width from 80 to 200 the split
    is on only at 140 or more, the agent pane's slot is the bottom third below
    140 and the right third at 140 or more, and the header's five keys come from
    the focused view's entry in the key table.
  - `test/unit/tui/frame.play.ts` (`OpenTuiPlay`, FFI-free, width given as the
    model's input): `Enter` pushes and `Esc` pops the stack, `-` goes to the
    previous view, `o` toggles the split, `Tab` walks the panels, the agent pane
    included, when no input has focus.
- **Integration:** `test/integration/tui/frame.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app: the
  header's connection, provider, version, lock and live word follow the
  fixture's connection, and its defect count matches the actor list. The
  failing checks and a job's progress land with #277 and #266, as named
  `describe` blocks in this file; before, the test asserts their slots are
  absent.
- **System:** `test/system/tui/frame.frames.ts` (the real TUI on Bun under a
  pty, per #333): Overview, Actors and an actor's State at 80×24, 120 and 140
  columns; the split at 140 and its absence below; the breadcrumb after a
  three-level drill-down and back; a resize from 140 to 100 and back. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's frame (header, breadcrumb, stack, command line), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
- Deferred (2026-12-31, the audit of closed console tickets): the
  header's provider and version (#253, #258), its defect count (#250),
  the failing checks (#277) and a job's progress (#266), each a todo or
  an absent slot named in the integration test; and Overview in
  `frame.frames.ts`, which joins with the terminal's Overview (#344).

## Log

- 2026-12-30: built (decision 964). The layout is `src/tui/layout.ts`'s
  `frameOf`, with `panelsOf`, `nextPanel`, `headerKeys` and
  `headerKeyLine`. The core gains `focus` and `previous`, with
  `Focused`, `RequestedPrevious` and the `-` key. `TuiConsole` draws
  the two header rows, the breadcrumb, the list, the detail and the
  agent's pane as bordered panels, and the command line. The first
  slice's stale bottom hint is gone. The fit snapshots now mask only
  data.
- Tests: unit `test/unit/tui/layout.test.ts` (the split, the agent's
  slot, the panels' tiling and the header keys at every width from 80 to
  200) and `test/unit/tui/frame.play.ts` (`Enter`, `Esc`, `-`, `o`,
  `Tab`, the agent's pane); integration
  `test/integration/tui/frame.test.ts` (the connection's name and URL,
  the lock and the live word, live and then stale; the slots #277, #266
  and #250 fill are absent; the provider and version are a todo for #253
  and #258); system `test/system/tui/frame.frames.ts` (Actors and State
  at 80×24, 120×30 and 140×40, the split only at 140, the breadcrumb
  after a three-level drill-down and back, a resize from 140 to 100 and
  back); and the parity scenario "the frame (#339)". The fit test
  asserts one key line per frame. There is no Overview screen yet: it
  joins the system test with its own ticket. The header's defect count
  waits for #250, because Shem's rows carry no status. Closed.
- 2026-12-31: the record of runs (the audit of closed console tickets): the
  lead's verify and the agent's runs passed on the landed tree (14d8d26c8).
  Console CI run 52905950683 on its sync (072bde7) passed on three runners and
  failed on macos-15-intel at the integration tier only on ticket 410's race
  ("Loading actors…" in `untrusted.test.ts` and `frame.test.ts`), open; a run
  green on all four is owed with 410's fix. the website's `npm test` passed on
  main at 683993d8d (42 pages and llms.txt, 0 broken links), so this ticket's
  docs build and link.
