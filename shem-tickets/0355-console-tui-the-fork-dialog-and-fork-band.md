---
id: 355
title: "Console TUI: the Fork dialog and fork band (C30)"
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

The Fork dialog and fork band (C30) (`research/console-interaction-guide.md`,
"Fork dialog and fork band (§4.8)"; "4.8 Fork (C30)") is built for the web
(#211) over core models both hosts draw. The terminal needs its own view of it:
the fields, previews and bands laid out at 80×24 and 140 columns, its keys, and
the page behind it kept drawn. The terminal draws `⑂` as `↪` (guide, "Status and
glyphs").

## Expected

- The dialog over #211's Logic, per the guide, on both connection kinds (local
  and production).
- The dialog sits in #352's terminal dialog frame (focus trapped, `esc close`,
  `Tab` between fields and buttons, `y` copy as command, the stale note and `R`,
  the refusals and the typed confirmation of the guide's "Confirmation" table).
- Forks tagged `forked:yes` and left out of checks and counts (C21, C30).
- The fork band's actions per the guide's 4.8 Result: "Compare with source"
  (the two states side by side in State, #348, with the differing paths
  marked), "Apply my edits to source" and "Remove" (when S14 exists).
- Resume names every real actor and function the fork's methods reach and asks
  for the typed key whenever that reach is not empty, on every connection, not
  only production (guide 4.8, Resume); creating a fork asks for the typed key on
  production while a fork cannot be removed.

## Plan

- After #352 and #347; needs #211 (Fork's Logic) and #349 (History).
- Gains with: #246 (fork an actor from turn N) and #254 (hold and resume; a fork
  starts held): until both land, `f` shows disabled with the reason "S5 not
  served" or "S13 not served".
- Later parts land with their tickets: "Apply my edits to source" with #356
  (Edit), What-if on a fork with #358, Invoke on a held fork with #359, bulk
  fork with #366 (C29, last in step 7).
- Step 7 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #211; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #255
  (remove an actor). Until then: a fork cannot be removed, said in the dialog,
  so production asks for the typed key on creating one.
- Map items: C30 (`research/console-functionality.md`).
- Guide sections: "Fork dialog and fork band (§4.8)"; "4.8 Fork (C30)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  12.
- TUI mock frames (`console/mocks/tui/frames/`): `62-fork.txt`,
  `63-fork-band.txt`, `06-fork-fresh-history.txt`, `07-invoke-held-fork.txt`,
  `17-fork-whatif-no-mode.txt`, `64-fork-edit.txt`, and the rest of the map's
  trace for C30.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/fork.play.ts` (`OpenTuiPlay`, FFI-free, on Node): `f`
  opens it at a turn, or shows disabled with its reason without S5 or S13; the
  fork band's keys (Compare with source, Apply my edits to source, open source);
  Resume asks for the typed key when the reach is not empty on a local
  connection and on production, and not when it is empty.
- **Integration:** `test/integration/tui/fork.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - before #246 and #254: `f` is disabled with its reason and no request leaves;
  - with them, as `describe("fork")` landing with the later of the two: a fork
    of o-48213 from turn 39 is a new actor under a fresh `create:` key, starts
    held, shares no machinery with its source, and is left out of checks and
    counts; Compare with source marks the paths that differ; Resume lists the
    reach (`payment`, `fn/card`, `inventory`) behind the typed key.
- **System:** `test/system/tui/fork.frames.ts` (the real TUI on Bun under a
  pty, per #333): the disabled key; with the gains, the dialog, the fork band
  (`↪ fork`), Compare with source and Resume's typed key, at 80×24 and 140
  columns. Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Fork dialog and fork band (C30), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
