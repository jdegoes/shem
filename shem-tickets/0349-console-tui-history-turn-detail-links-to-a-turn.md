---
id: 349
title: "Console TUI: History, turn detail, links to a turn, export and import (C14, C43)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

History (`research/console-interaction-guide.md`, "4.2 History (C14)") lists
turns and attempts newest first; `Enter` opens turn detail (input, decision,
diff, wires); "copy link to this turn" gives a link the terminal opens with
`shem console /order/o-48213/history?turn=42`; History exports as a test (C43)
and imports. The web builds it in #205, from S1, with the observed tape where
S1 is missing.

## Expected

- History and turn detail over #205's Logic, with `[` `]`, `Enter`, `v` for
  Golem's raw entries, and the write keys on an attempt.
- Copy link (OSC 52) and the same link opened from argv (#336) at the same
  turn, on the reader's own connection.
- Export as a test and import, with the file path asked on the command line.

## Plan

- After #347; needs #205 (History's Logic) and #240 (the journal on `shem dev`).
- Step 3 (the developer's loop on `shem dev`) of the map's "Order to build"
  (`research/console-functionality.md`).
- Web counterpart: #205; it owns the Logic, and this ticket is its terminal
  view.
- #240 is a hard need, not a gain: on `shem dev` History reads the journal, and
  there is no degraded History there.
- Gains with (works without, and adds what each brings when it lands): #241 (the
  turn journal on every provider; until then a connection without the journal
  shows the observed tape, what this console saw live, marked as not the
  journal), #248 (serve an implementation's state Schema; until then turn detail
  shows raw state), #358 (What-if from a turn; until then the key is disabled
  with its reason).
- Map items: C14, C43 (`research/console-functionality.md`).
- Guide sections: "History tab and turn detail (§4.2)"; "4.2 History (C14)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  21, 44, 50, 73.
- TUI mock frames (`console/mocks/tui/frames/`): `49-history.txt`,
  `50-turn-detail.txt`, `51-attempt-detail.txt`, `52-export-test.txt`,
  `108-staging-tape.txt`, `112-golem-history.txt`, `156-history-import.txt`,
  `269-history-copy-link.txt`, and the rest of the map's trace for C14.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/history.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `Enter` into turn detail and back, `[` `]`, `v` on Golem's raw entries, copy
  link, the export path asked on the command line.
- **Integration:** `test/integration/tui/history.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app:
  - a seeded order's history matches the journal, and after #270's incident
    seed, attempt 42✘ of o-48213 among it;
  - a link copied in one console process opens the same turn in a second, and a
    link made by the web's core (#205's link function) opens the same turn from
    argv (use case 50);
  - an exported test runs and passes; an import shows its turns;
  - a connection without the journal, played by #331's capability stub, shows
    the observed tape and its mark.
- **System:** `test/system/tui/history.frames.ts` (the real TUI on Bun under a
  pty, per #333): History, turn detail and attempt detail at 80×24 and 140
  columns, a deep link from argv to a turn, and the observed tape's mark. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's History, turn links, export and import, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: the History tab joins ticket 337's untrusted-text tests (its Done
  when's deferral).
