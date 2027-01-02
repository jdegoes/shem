---
id: 580
title: "Console: an events stream that opens and drops at once reconnects forever"
state: open
kind: bug
area: [console, web, tui]
assignee: a2565
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 559 (decision 1280) retries a lost events stream after 1, 2, 4,
8 and 16 s, and each answered try starts the sequence over. A stream
that opens and then drops therefore resets it on every open: a proxy
that accepts and then cuts the connection, or a 200 followed by an
immediate close. So a flapping server shows "◌ reconnecting" forever.
It never reaches "✗ lost", and the console asks again about once a
second for as long as it runs, hammering the server.

Found by a849e on ticket 560: since 559, the `cut` stub (open, then
close) never reaches lost, and 560's walk takes its lost chip from
`garbled` instead.

## Expected

An open counts as a success only once the stream has proven alive: it
has stayed up for a while (for example 30 s), or it has delivered an
event. Once ticket 561 lands, a keep-alive line counts as well.
Otherwise the attempt counts as a failure, so the 1, 2, 4, 8, 16 s
sequence runs out and "lost" shows, with the last reason. A stream
that has proven alive and then drops starts the sequence over, as
today.

## Done when

- Fail-first, on main: a stub accepts `?events` and closes it at once.
  For both readers (the core client and the web feed), a case asserts
  "lost" after the fifth attempt, and the stub's request count. It
  fails on main, where the reader keeps reconnecting.
- A stream that delivers an event, then drops, still resets the
  sequence (a case). So does one that stays up past the alive time (a
  case, the time shortened through a seam).
- Shem 561 (9c39f0d68, decision 1186) has landed: an idle `?events`
  sends a blank line every 15 s. A keep-alive received counts as proof
  of life and resets the sequence, as an event does, because it shows
  the stream is open and being read end to end. An open with no
  keep-alive and no event within the alive time does not count. Both
  readers drop blank lines before decoding (core/client.ts's
  `Stream.filter` after `splitLines`, web/feeds.ts's `continue`), so
  the proof of life must observe lines before that filter, not events
  after it. Add a unit case for each reader: a stream that sends only
  keep-alives, then drops, resets the sequence.
- Pin the blank-line handling with a unit case for each reader: blank
  lines before and between events decode to just the events, with no
  bad answer and no state change of their own.
- The choice goes in a new decision from a2565's block. It names 1282,
  which lands with 575 and cannot be edited after. 559's `bodyTimeout`
  of 0 stays: a line every 15 s does not guarantee a proxy leaves the
  stream alone.
- The alive time is named in the Shem guide and the website's console
  guide, next to 559's retries.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead at the coordinator's request,
  from a849e's finding on ticket 560. It goes to 559's agent. The fix
  is the coordinator's: reset only after the stream has proven alive.
  Once 561 lands, keep-alive lines count toward that.
- 2027-01-02: 561 landed at 9c39f0d68. At the coordinator's request the
  console lead added the keep-alive items above: keep-alives count, are
  seen before the blank-line filter, and get a unit case, and both
  readers' blank-line handling is pinned. Both readers already skip
  blank lines on main, so 561 is not read as garbled.
