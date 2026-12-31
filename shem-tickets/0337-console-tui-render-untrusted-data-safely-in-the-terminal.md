---
id: 337
title: "Console TUI: render untrusted data safely in the terminal"
state: closed
kind: feature
area: [console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916, 963]
resolution: fixed
closed_by: null
---

## Problem

Actor state, errors, keys, event payloads and agent answers are untrusted text.
On the web #193 keeps them out of HTML. In a terminal the danger is different:
control characters and escape sequences (CSI, OSC, DCS) in a value can move the
cursor, rewrite the frame, set the window title, change colours, hide text, or
write the clipboard through OSC 52. The map also says that in the terminal an
application's State renderer (C13) is trusted application code, not sandboxed
as on the web (`research/console-functionality.md`, C13).

## Expected

- Every untrusted string reaches OpenTUI's `text` and `span` elements only
  after one core-side function maps control characters and escape sequences to
  a visible escaped form (`\x1b`, `\u0007`), with tabs and newlines laid out,
  never passed through; width is measured on the escaped form, so a value
  cannot break the frame's columns (wide and zero-width characters included).
- OSC 52 copies only what the user chose (`y`, a copy button): the escaped
  value or the printed command, never raw bytes from the data.
- The window title and the terminal's colours are set by the host alone.
- OSC 8 hyperlinks from data are never emitted: a link is drawn as its visible
  text and its target, so a label cannot hide where it goes; bidi overrides and
  isolates (U+202A to U+202E, U+2066 to U+2069) and C1 controls (0x80 to 0x9F,
  0x9B CSI and 0x9D OSC among them) are escaped like C0; a very long value is
  cut to its field with a mark, never wrapped across the frame.
- The same rule covers every untrusted source, not only actor data: server error
  bodies, connection names, pinned notes (C3) and agent answers (C33).
- The width model is a pure function in `src/tui/layout.ts` (decision 916), so
  it is tested without a terminal.
- An app renderer (C13) loaded by the terminal runs as trusted application
  code, said in Settings and in the State tab's renderer note; one that throws
  or overruns its time falls back to the default tree view, as on the web.

## Plan

- After #336 (the host); needs #193 (the web's rule and the renderer contract
  in core) and #192 (the threat model, which gains the terminal's rows).
- Step 2 of the map's "Order to build": before any screen shows actor data.
- Web counterpart: #193.
- Map items: C13 (`research/console-functionality.md`).
- Guide sections: "4.1 State (C13, C15)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `44-state-raw.txt`,
  `47-state-markdown.txt`, `48-state-large.txt`, `03-copy-command-mcp.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:**
  - `test/unit/tui/untrusted.test.ts` (pure, on Node): the escape function and
    `src/tui/layout.ts`'s width model over a generated corpus covering each
    class (CSI, OSC title, OSC 52, OSC 8, DCS, BEL, a lone ESC, C1 bytes 0x9B
    and 0x9D, bidi overrides and isolates, wide and zero-width characters, a 100
    000-character value): nothing passes raw, the escaped width is what the
    layout reserves, a long value is cut with its mark; the generator's coverage
    check fails when a class is missing.
  - `test/unit/tui/untrusted.play.ts` (`OpenTuiPlay`, FFI-free): a view fed such
    values draws the escaped form; `y` copies only the chosen text.
- **Integration:** `test/integration/tui/untrusted.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app: an
  actor whose state, key and error the test sets to carry each class opens in
  State, History and Events; a connection name, a pinned note in the project
  file and a server error body carrying them; and a stub agent answer (#371's
  stub endpoint) carrying them. In each case no raw escape, OSC 8 or C1 byte
  reaches the host's output buffer; a renderer that throws falls back to the
  tree.
- **System:** `test/system/tui/untrusted.frames.ts` (the real TUI on Bun at
  80×24 and 140 columns, per #333): the frame after opening that actor equals
  the frame for the same actor with the escapes removed, cell for cell outside
  the value; the bytes written to the pty hold no OSC 8, OSC 52 or title
  sequence the host did not make, and the title is unchanged. Its scenarios join
  #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's handling of untrusted text and of app renderers, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
- Deferred until each exists (2026-12-31, the audit of closed console
  tickets): the History tab (#349), pinned notes (#343), agent answers
  (#371) and a renderer's fallback (#193) join these tests when they
  land, each named in that ticket's Log.

## Log

- 2026-12-30: built (decision 963). `src/core/untrusted.ts`'s
  `escapeUntrusted` escapes every control, escape, C1, bidi and format
  character. `src/tui/layout.ts`'s `cell` and `cellLine` escape a text
  and then fit it in display columns. Every text the terminal's views,
  components, gallery and first run draw goes through them. `y` on an
  actor copies its escaped `shem inspect` command (`copiedCommand`). The
  frames helper's fit rule now counts a wide character as two columns.
- Tests: unit `test/unit/tui/untrusted.test.ts` (a corpus of each class:
  CSI, OSC title, OSC 52, OSC 8, DCS, BEL, a lone ESC, C1 0x9B and 0x9D,
  bidi, wide and zero-width characters, a 100 000-character value; the
  coverage check fails on a missing class) and `untrusted.play.ts` (the
  list, State, Events, the tail, the connection's name and the gallery
  draw nothing raw; `y` copies only the escaped command); integration
  `test/integration/tui/untrusted.test.ts` (a hostile order in the list,
  State, Events and the tail; a hostile connection name from the
  project's file through the host's start; a server's hostile error
  body); system `test/system/tui/untrusted.frames.ts` (at 80×24 and
  140×40 the frame keeps its clean twin's borders; under a pty `shem
  console` writes no OSC 8, OSC 52 or title); and the parity scenario
  "untrusted text (#337)".
- Not yet testable here: the History tab (#349), pinned notes (#343),
  agent answers (#371) and app renderers with their fallback (C13,
  #193). None of them exists yet. Each joins these tests when it lands,
  and the terminal runs no renderer until #193. Closed.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket in it;
  the website's `npm test` passed on main at 683993d8d (42 pages and llms.txt, 0
  broken links), so this ticket's docs build and link.
