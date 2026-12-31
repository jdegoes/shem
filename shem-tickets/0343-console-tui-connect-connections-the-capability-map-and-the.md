---
id: 343
title: "Console TUI: Connect, connections, the capability map and the project file (C1 to C3)"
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

Connect in the terminal (`research/console-interaction-guide.md`, "1 Connect
(C1, C2, C3)"): `shem console` opens the last connection; `shem console --url
... --token-env SHEM_TOKEN` connects to one; `:connect` lists the saved ones.
The web's Connect screen (#197) adds and tests a connection, reads the
capability map (from S12 when it exists, probed from today's routes until then)
and the project file; every screen decides what to show from the capability
map, never from the provider's name. The terminal shows the same, with its own
first-run screen and its 401, 403 and old-Shem answers drawn in the frame.

## Expected

- The first-run screen, the saved list (`:connect`), add and test a
  connection, and the switcher, over #197's core Logic.
- Each failure as the guide draws it (401, 403 with the token's role, an old
  Shem with what will not work), with Edit connection and Copy details.
- The capability map shown on Connect and read by every terminal screen; pinned
  notes from the project file (C3).
- Tokens read from the environment variable named, never echoed in a frame.
- A module loaded in memory as a connection kind (C1), as on the web (#197):
  `shem console --module <path>` (the flag's name provisional) runs the
  application in-process on the memory provider, marked as such in the header,
  with nothing kept after quit.
- A read-only token's role shown on Connect, and the switcher's list from the
  shared connection store.

## Plan

- After #336 and #339; needs #197 (Connect's Logic and the capability map) and
  #191's connection store, which the terminal shares.
- Step 2 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #197; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #253 (a
  route listing what a provider serves). Until then: the capabilities are probed
  from today's routes and marked as probed.
- Map items: C1, C2, C3 (`research/console-functionality.md`).
- Guide sections: "Connect (§1)"; "1 Connect (C1, C2, C3)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  29, 38, 50, 57.
- TUI mock frames (`console/mocks/tui/frames/`): `32-first-run.txt`,
  `33-connect.txt`, `34-connect-401.txt`, `35-connect-list.txt`,
  `120-connect-403.txt`, `121-connect-old.txt`, and the rest of the map's trace
  for C1.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/connect.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  the first run, `:connect` and its list, the switcher, adding a connection with
  `--token-env`, each failure's next actions (Edit connection, Copy details).
- **Integration:** `test/integration/tui/connect.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app:
  - on the gated variant (decision 916): connecting by URL and token variable, a
    wrong token (401), and a read-only token (403 with its role shown);
  - the capability map read for the fixture matches what its routes serve,
    marked as probed until #253;
  - an old Shem and a Golem or Cluster connection, played by #331's capability
    stub, show what will not work;
  - a pinned note from a project file the test writes shows on its actor and
    type;
  - a memory-module connection (`--module` on the fixture's module) lists the
    module's actors and leaves nothing on disk after quit.
- **System:** `test/system/tui/connect.frames.ts` (the real TUI on Bun under a
  pty, per #333): first run, the list, the switcher, a 401, an old Shem and a
  memory-module connection, at 80×24 and 140 columns; the token's value appears
  in no frame and in no byte written to the pty. Its scenarios join #334's
  parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Connect, `:connect`, `--token-env` and `--module`, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: pinned notes join ticket 337's untrusted-text tests (its Done
  when's deferral).
