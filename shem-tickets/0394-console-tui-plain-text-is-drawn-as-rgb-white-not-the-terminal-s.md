---
id: 394
title: "Console TUI: plain text is drawn as RGB white, not the terminal's default colour"
state: closed
kind: bug
area: [console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [915, 924, 928, 947]
resolution: fixed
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
- 2026-12-30: the white is OpenTUI's (`@opentui/core` 0.9.19), not
  `@effect/ui-opentui` 4.2.3's, which creates each renderable with no
  colour and leaves an `undefined` one to OpenTUI's default. Read from the
  installed package's source maps: `TextBufferRenderable`'s default `fg` is
  `RGBA.fromValues(1, 1, 1, 1)` (RGB white; `src/renderables/
  TextBufferRenderable.ts`, line 55), `Box`'s default `borderColor` is
  `#FFFFFF` (`src/renderables/Box.ts`, line 115), the input's text colours
  are `#FFFFFF`, and a frame's clear leaves every blank cell's foreground
  RGB white (the native clear takes a background only). OpenTUI does have
  the terminal's default, `RGBA.defaultForeground()` (intent `default`,
  drawn as `ESC[39m`). The fix, in `src/tui/` only (decision 947): every
  text, border and input is given `plain` (that default) or a tone, which
  is `plain` where the mode has no colour for it; and the renderer runs
  `plainCells` on each frame (`postProcessFns`), which puts any cell still
  in RGB, the blank ones above all, in the default foreground. Tests: the
  unit tier checks each mode's default foreground and the post-process;
  the integration tier walks the rendered tree on the list, an actor and
  the palette for any text, border or input not in the default foreground
  or a palette index; the pty frames check `shem console`'s bytes: no
  `38;` under `NO_COLOR`, no `38;2` in 256 or 16 colours, `ESC[39m`
  present. A standalone repro (Bun, `@opentui/core` 0.9.19 alone) and a
  draft issue for John to send are in
  `~/Documents/opentui-bug-reports-2026-12-30/` (`DRAFT-ISSUE.md`,
  `repro.ts`, `run.ts`, `package.json`); nothing was sent.
- 2026-12-30: the Linux run (`scripts/linux-test.sh`) failed the 16
  colours case: with `TERM=xterm` and no `$COLORTERM` or `$TERM_PROGRAM`,
  OpenTUI found no 256 colours and wrote each palette index as RGB
  (`ESC[38;2;0;128;0m`). This Mac passed only because the test inherited
  its terminal's `COLORTERM=truecolor`. The host now gives the renderer an
  environment with `TERM=xterm-256color` in 256 and 16 colours
  (`terminalOptions`, decision 947); the pty frames add both modes on a
  bare terminal (no `$COLORTERM`, no `$TERM_PROGRAM`), and the unit tier
  checks the environment. A second repro (`repro-indexed.ts`,
  `run-indexed.ts`) and a section of `DRAFT-ISSUE.md` are in the same
  folder; nothing was sent. Closed.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket's fix in
  it, Linux included (ubuntu-24.04 and ubuntu-24.04-arm); the website's `npm
  test` passed on main at 683993d8d (42 pages and llms.txt, 0 broken links), so
  this ticket's docs build and link.
