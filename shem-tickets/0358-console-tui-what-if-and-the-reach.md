---
id: 358
title: "Console TUI: What-if and the reach (C28)"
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

What-if and the reach (C28) (`research/console-interaction-guide.md`, "What-if
dialog (§4.11)"; "4.11 What-if (C28)") is built for the web (#214) over core
models both hosts draw. The terminal needs its own view of it: the fields,
previews and bands laid out at 80×24 and 140 columns, its keys, and the page
behind it kept drawn. What-if runs the application module in a sandbox, every
outgoing call stubbed; in the terminal the module runs in a child process the
TUI starts, holding neither the token nor the model's key.

## Expected

- The dialog over #214's Logic, per the guide, on both connection kinds (local
  and production).
- The dialog sits in #352's terminal dialog frame (focus trapped, `esc close`,
  `Tab` between fields and buttons, `y` copy as command, the stale note and `R`,
  the refusals and the typed confirmation of the guide's "Confirmation" table).
- The module loaded in a child process with no token or key (as the architecture
  note's What-if rule says for the web's backend): neither is in its
  environment, its argv or a file it can read, and it talks to the console only
  over its stdio channel.

## Plan

- After #352 and #347; needs #214 (What-if's Logic and its module host).
- Rerunning a past turn from History comes with #349 and #240 (step 3): until
  then What-if runs a new input on an actor.
- Step 3 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #214; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #241 (the
  turn journal on every provider), #240 (a turn journal on `shem dev`), #258
  (serve each actor's code revision). Until then: only a new input can be run,
  not a past turn, without the journal.
- Map items: C28 (`research/console-functionality.md`).
- Guide sections: "What-if dialog (§4.11)"; "4.11 What-if (C28)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  1, 22.
- TUI mock frames (`console/mocks/tui/frames/`): `67-whatif.txt`,
  `65-fork-whatif.txt`, `17-fork-whatif-no-mode.txt`,
  `18-fork-whatif-on-source.txt`, `21-removal-retry-replay.txt`,
  `206-whatif-local-build.txt`, and the rest of the map's trace for C28.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/whatif.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `i` opens it on an actor (and on a turn, once #349 lands), the input editable,
  the result and the reach (every outgoing call stubbed) as lists.
- **Integration:** `test/integration/tui/whatif.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app (gated
  variant, so a token exists):
  - a new input run on a seeded order through the fixture's module gives its
    result and reach, with nothing sent from the sandbox (the fixture sees no
    request from it);
  - the child process's environment (read from the process) and argv hold
    neither the connection's token nor the model's key, and the files it opens
    (`lsof` on the child) exclude the console's stored files;
  - with #240 and #349, as `describe("rerun a turn")` landing with the later:
    rerunning attempt 42✘ on the v14 module gives the same defect, and on v15
    gives ok.
- **System:** `test/system/tui/whatif.frames.ts` (the real TUI on Bun under a
  pty, per #333): What-if's result and reach, and the local build's form, at
  80×24 and 140 columns. Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's What-if and the reach (C28), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
