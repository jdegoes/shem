---
id: 394
title: "Console TUI: plain text is drawn as RGB white, not the terminal's default colour"
state: open
kind: bug
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [915, 924, 928]
resolution: null
closed_by: null
---

## Problem

The terminal host draws text that has no style of its own as truecolour
white (`ESC[38;2;255;255;255m`), not the terminal's default foreground.
It does so under `NO_COLOR` and `--no-color` too (decision 928's "none"
mode), so a user's theme does not reach plain text, and a light terminal
theme shows white text on a light background. Found by ticket 333's pty
frames on Bun 1.3.14 with `@effect/ui-opentui` 4.2.3 and `@opentui/core`
0.9.x. The likely cause is the host renderer's default foreground; that
it is `RGBA.defaultForeground()` is unverified.

## Expected

- Unstyled text is drawn with the terminal's default foreground (`ESC[39m`
  or no colour sequence) in every colour mode, and no colour sequence at
  all under `NO_COLOR`.

## Plan

- Ranked next among the console-tui bugs, before #336 builds more screens
  on the host.
- Fix it in our own host whatever OpenTUI does: `src/tui/` draws unstyled
  text in the terminal's default foreground, and under `NO_COLOR` emits no
  colour sequence at all. Use the installed `@opentui/core` API where it
  offers "terminal default" (read the tarball); otherwise the host
  post-processes or wraps the renderer's output so no default-white
  sequence reaches the terminal.
- Nothing is sent upstream. If the white comes from OpenTUI (or
  `@effect/ui-opentui`), write a minimal repro and a draft issue into
  `~/Documents/opentui-bug-reports-2026-12-30/` for John to send, and name
  the path in the Log.

## Done when

- **Unit** (`test/unit/tui/colour.test.ts`, extended): each colour mode's
  default foreground is the terminal default, not an RGB value.
- **Integration** (`test/integration/tui/first-slice.test.ts`, extended): the
  rendered buffer's plain cells carry no explicit foreground.
- **System** (`test/system/tui/pty.frames.ts`, extended): under a pty, with
  `NO_COLOR=1` the first slice's output has no `38;` sequence, and in the 256
  and 16 modes plain text carries no `38;2` sequence.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: filed from ticket 333's finding.
