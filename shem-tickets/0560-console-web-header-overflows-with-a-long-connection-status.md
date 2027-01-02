---
id: 560
title: "Console web: a long connection status pushes the header past an 800 px window"
state: closed
kind: bug
area: [console-web]
assignee: console-header-overflow-560
created: 2027-01-01
updated: 2027-01-01
decisions: [1268]
resolution: fixed
closed_by: console-header-overflow-560
---

## Problem

At 800 px the header folds its controls behind ⋯, but the connection
status chip keeps its full text. When the status is long, the header
is wider than the window. In CI run 53210128615 (Shem 9f88fce, Intel
properties-firefox) the chip read "✗ lost: the events stream was lost:
TypeError: terminated", next to "◐ stale". The avatar button's right
edge was at 820.1 px (x 790.1, width 30) in an 800 px window, and
frame.walk's 800 px case failed (ticket 549). The screenshot is in
that run's `walks-properties-firefox-macos-15-intel` artifact.

Ticket 559 fixes why the stream was lost there. This ticket fixes the
layout: any status text, a long server error included, can reach
the header.

## Expected

The header never grows past the window. A long status is cut to the
room it has, ending in an ellipsis. Its full text stays readable in
the chip's title and in the footer or the status's own detail, and
the chip keeps its mark (✗, ◐) and word ("lost") visible.

## Done when

- Fail-first, on main: a web walk case at 800 and 760 px whose stub
  loses the events stream with a long message (at least 120
  characters) asserts "none past the viewport" (`overflowOf`). It
  fails on main, naming the header's element past 800.
- The same case checks that the chip's mark and word are visible and
  that the full message is reachable by the chip's title.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-01: filed by the console lead from ticket 549's first red with
  diagnostics (run 53210128615).
- 2027-01-01: the walk, `test/system/web/header-status.walk.ts`, at
  800 and 760 px. The capability stub gains two losses on a route
  (`test/fixture/capability-stub.ts`):
  - `cut`: the stream opens, then its socket closes, which is CI's
    own "TypeError: terminated";
  - `garbled`: 50 ms after the stream is asked, it gets bytes that
    aren't HTTP, so the chip says the server did not answer, with
    Node's HTTPParserError, about 140 characters. The capability
    probe is forwarded.

  The runs, one line each:
  - Run 1, runner (pid 80326, exit 1): unusable. The walk's connections
    named no `types`, so `shem console --web` exited 2. I added them.
  - Run 2, runner (pid 4702, exit 1): `cut` failed as CI did,
    `button.avatar right 900.6` at both widths. `garbled`, which
    answered at once, read "● connected" after 30 s. I guessed the
    probe was garbled too, and made it forwarded.
  - Run 3, runner (pid 25049, exit 1): the same, so that guess was
    wrong. I made the walk's timeout list what the stub saw.
  - Run 4, runner (pid 71812, exit 1): the stub saw the stream asked
    once, not as a probe, and garbled, and the chip still read
    connected (finding (b) below). I delayed garbled's bytes by 50 ms,
    as `cut` waits.
  - Run 5, unlocked single file (pid 16373, exit 1): `garbled` went
    lost, and the avatar ran to 1455 px at both widths.
  - Run 6, runner, the fail-first evidence (pid 21177, exit 1): all 4
    cases failed, `button.avatar right 1455` (garbled) and `right
    900.6` (cut) at 800 and 760, and the other 44 web tests passed.
    `evidence/ticket-560/fail-first.txt`.
  - Run 7, unlocked single file, on the fix (pid 79568, exit 0): all
    4 passed.
- 2027-01-01: two possible bugs found on the way, sent to the console
  lead, who filed them as tickets 574 (a) and 575 (b). 559 is
  redefining these states. Neither is fixed here.
  - (a) A non-200 on `?events` shows "connected". This comes from
    reading the code; no run shows it. feeds.ts ends the feed with
    `kind: kindOf(upstream.status)`, and client.ts's `kindOf` makes
    500, 502, 503 and 504 "bad-answer". `tracked`'s `met` marks the
    connection lost only for "unreachable". So a stream a proxy cuts
    with a 502 reads "● connected".
  - (b) A loss is overwritten by a later successful read. Runs 3 and 4
    (the stream garbled at once: the chip read connected after 30 s)
    against run 5 (the same 50 ms later: lost, and it stayed lost).
    `met` sets lost on the stream's error, and any later read's `ok`
    sets `{state: "connected", message: null}`. So a stream that fails
    before the first reads answer is gone from the chip.
- 2027-01-01: the fix (decision 1268). `connectionChipWordOf` gives
  the chip's parts. The web draws the word (`[data-part=word]`, never
  shrunk) and the reason (`[data-part=why]`, cut with `…`) in a chip
  that alone may shrink, with the whole status as its title. The
  footer doesn't repeat the reason: the title is where the whole
  status is read (decision 1268). Expected said "and in the footer
  or the status's own detail", and the Done-when asks for the title
  only. A unit case in `test/unit/frame.test.ts` covers the parts.
- 2027-01-01: the runs on main 8c6c54c16, before 559. `--changed
  origin/main` (pid 34763, exit 0): unit, integration, web, tui and
  parity passed. `--properties --changed origin/main` (pid 87051,
  exit 0): all eight tiers passed. An earlier `--changed` launch (pid
  55196) was stopped while it was queued, before it took the lock,
  since main had moved. The website's `npm test` passed.
- 2027-01-01: rebased onto main d54c1b96b, with ticket 559. 559 gives
  the chip `◌ reconnecting` and a `● connected · not shown
  HH:MM:SS–HH:MM:SS UTC` gap with its sentence as the title.
  - `connectionChipWordOf` now covers both. The gap's `· not shown …`
    is the part that is cut, and its title is 559's sentence. The unit
    case covers them.
  - Since 559, a `cut` stream is asked again forever, so it never
    reaches lost. Its chip reads reconnecting, then the gap, in turn.
    `garbled` is never answered, so it is lost at once with its long
    reason.
  - The walk now has three chips at 800 and 760: lost (garbled),
    reconnecting (cut) and the gap (cut). Each is measured in one
    synchronous snapshot taken while it shows, so the chip can't
    change between a wait and a read.
  - `cut` holds the stream open 2 s (`CUT_AFTER_MS`), so the gap chip
    stays on screen.
  - Run 8, unlocked single file (pid 74055, exit 0): all 6 passed.
  - `--changed origin/main` on d54c1b96b (pid 87306, exit 0): unit,
    integration, web (header-status's 6 cases), tui and parity passed.
    The properties run on 8c6c54c16 stands for the properties tiers,
    as the console lead said.

  `evidence/ticket-560/{fail-first,changed.runner,properties.runner}.txt`.
  Closed.
- 2027-01-01: rebased onto main c487bef4a, after ticket 557 and
  decision 1206. 557
  changed `copy.ts` and `style.ts` in the Agent tab's budget bars,
  away from the chip, and nothing of the chip imports them. 563's
  Shem `Http.ts`, `node.ts` and `internal/fetch.ts` reach 560 by no
  import (decision 1206). So there was no rerun (decision 1051). Only
  DECISIONS.md conflicted, and both entries are kept, main's first.
  `decision-numbers.test.ts` and `frame.test.ts` passed, run directly
  (23 of 23).
