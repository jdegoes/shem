---
id: 362
title: "Console TUI: Export"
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

`E` and the actor's More › Export write an actor's state or history as a
file; bulk Export does so over marked rows or a query. On the web it is a
download; in the terminal, often over SSH, there is no download, so the TUI
writes the file on the machine the console runs on and names its path in the
command line, and offers the equivalent `shem` command to run where the file
should land. The model is the core Logic of ticket 218.

## Expected

- Export per G-UI, one actor and bulk, as terminal views of #218's Logic: a path
  field defaulting under the working directory, an existing file refused unless
  replaced on purpose, the written path in the command line.
- A file name derived from an actor's key (untrusted data) never leaves the
  chosen folder: `/`, `..`, an absolute path, a NUL byte or a control character
  in a key is encoded in the name, not followed.
- The printed command shell-quotes every untrusted value (decision 916).
- The printed command copied with `y` (OSC 52) for a remote session.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #352 (the
  dialog frame) and #348 (the State tab). Bulk Export lands with #366 (the bulk
  dialog); one actor's Export does not wait for it.
- The map's "Order to build" (`research/console-functionality.md`): step 2
  for one actor's Export (read-only over today's routes; its history with #240,
  step 3); bulk Export after C29, step 7.
- Web counterpart: #218. The Logic is #218's, in the core; this ticket is its
  terminal view.
- Part of #187 (the umbrella).
- Map items: C29 (`research/console-functionality.md`).
- Guide sections: "4 Actor detail (C12)"; "Bulk and job dialog (§5.4)"; "Keys";
  "The frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `101-keys.txt`. No TUI frame
  draws Export's dialog; the keys overlay `101-keys.txt` lists `E` (export as a
  test, a file). Export as a test (C43) is #349's, with `52-export-test.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/export.play.ts` (`OpenTuiPlay`, FFI-free): the
  default path; an existing file asks before replacing; the command line shows
  the written path; and `test/unit/tui/export-path.test.ts` (pure): the name
  derived from keys `../../etc/passwd`, `/abs`, `a\u0000b`, `a\u001b[2J` and a
  4 096-character key stays one file inside the chosen folder, and the printed
  `shem` command shell-quotes each such key.
- **Integration:** `test/integration/tui/export.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: an export from the dialog writes the actor's state from the
  throwaway app to a temporary folder, and the file decodes with the actor's
  Schema; an actor seeded with the key `../escape` writes inside the folder and
  nothing outside it (the test lists the parent folder before and after). Its
  history in the export lands with #240 ("history" `describe` block); bulk
  Export over two marked rows lands with #366 ("bulk" `describe` block).
- **System:** `test/system/tui/export.frames.ts` on Bun (#333): the export
  dialog and its result at 80×24 and 140 columns; a parity scenario for the
  printed command (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
