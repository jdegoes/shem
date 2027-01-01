---
id: 560
title: "Console web: a long connection status pushes the header past an 800 px window"
state: open
kind: bug
area: [console-web]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
