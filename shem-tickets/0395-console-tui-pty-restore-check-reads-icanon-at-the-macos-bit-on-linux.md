---
id: 395
title: "Console TUI tests: the pty's restore check reads ICANON at macOS's bit, so on Linux raw mode looks restored"
state: closed
kind: bug
area: [console-tui, tests]
assignee: console-ci
created: 2026-12-30
updated: 2026-12-30
decisions: [928, 935]
resolution: fixed
closed_by: 2b8e0ef91
---

## Problem

On ubuntu-24.04, Console run 52852606054 on jdegoes/shem stopped at the
tui tier, in `test/system/tui/pty.frames.ts`. The failing case was not
the console's. It was the planted crash, a shell that enters the
alternate screen, runs `stty raw -echo` and exits 1. That case passed on
macOS and failed on Linux, with `the alternate screen was entered 1× and
left 0×; echo (ECHO) is off`.

The probe is meant to leave the terminal broken, so those two findings
were correct. What was missing was the third finding, `raw mode is on`.
The `q`, SIGINT and resize cases with the real `shem console` passed
before it.

The cause is in the test helper, `test/system/tui/pty.ts`. It reads
termios `c_lflag` from `Bun.Terminal.localFlags` and uses macOS's bit
values, `ECHO = 0x8` and `ICANON = 0x100`. `ECHO` is 0x8 on Linux too,
but `ICANON` there is 0x2 (`<asm-generic/termbits.h>`). On Linux, 0x100
is `TOSTOP`, which is off on a fresh pty, so the check
`(began & ICANON) !== 0` never held. On Linux the helper could not see a
terminal left in raw mode.

The console itself does not leave the terminal broken on Linux. Each
case that runs it checks for the alternate screen left and echo back on.
With the bit corrected, those cases also check canonical mode on Linux,
and they pass in an ubuntu:24.04 container (`scripts/linux-test.sh`).

## Expected

- The restore check reads each mode by its own platform's bit, so a
  terminal left in raw mode fails it on Linux as on macOS.

## Plan

- `ICANON` is 0x2 on Linux and 0x100 elsewhere. `ECHO` is 0x8 on both.
- Add a regression check that reads each mode alone, so a wrong bit
  fails on the platform that has it.

## Done when

- **System** (`test/system/tui/pty.frames.ts`): the planted crash names
  raw mode, echo and the alternate screen on Linux and on macOS. A crash
  that leaves only `-icanon` is named by raw mode alone, and one that
  leaves only `-echo` by echo alone. The `-icanon` case fails on the old
  bit on Linux.
- `npm test` in `code/shem-console` passes on macOS and in
  `scripts/linux-test.sh` (ubuntu:24.04, arm64).

## Log

- 2026-12-30: filed and fixed from Console run 52852606054 (ticket 335).
  The Linux run is in Docker on John's Mac:
  `code/shem-console/scripts/linux-test.sh test`. It uses an
  ubuntu:24.04 image with Node 24, Bun 1.3.14 and Playwright's
  dependencies, and the host's architecture (arm64).
- 2026-12-30: the bits read on a pty under Bun 1.3.14, before and after
  `stty -icanon`. On Linux (ubuntu:24.04, arm64) `c_lflag` went from
  0x8a3b to 0x8a39: bit 0x2 cleared, and 0x100 was off throughout. On
  macOS it went from 0x5cf to 0x4cf, bit 0x100 cleared. So the old check
  could not fire on Linux, and the new `-icanon` case fails there on the
  old bit.
