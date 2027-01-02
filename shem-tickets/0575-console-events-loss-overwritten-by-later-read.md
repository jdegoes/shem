---
id: 575
title: "Console: an events stream lost before the first reads answer is forgotten by them"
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

`tracked` (`src/core/client.ts`) keeps one connection state for every
request. Its `met` sets "lost" on the events stream's `unreachable`
error, and any later request's success (the actor list, inspect, the
counts) sets `{state: "connected", message: null}`. Nothing remembers
that the events stream itself is still down. So a stream that fails
before the first reads answer disappears from the header's chip.

Evidence, from a849e's work on ticket 560 (single-file web walks over
a stub whose `?events` socket is sent non-HTTP bytes):

- Runs 3 and 4 (exit 1): the stub saw `?events` asked once, not as a
  probe, and it sent the bytes at once. After 30 s the chip read
  "● connected" (`page.waitForFunction` timed out: "the chip read: ●
  connected").
- Run 5: the same bytes sent 50 ms later went "lost", with the full
  message, and stayed lost.

Which read overwrote the loss isn't pinned down.

## Expected

The events stream's state is its own. A successful read elsewhere says
the server answers, but it doesn't say the stream is heard. The header
shows the stream down (under ticket 559's states, "reconnecting", then
"lost") until the stream itself is heard again, whatever other requests
answer in between.

## Done when

- Fail-first, on main: a core unit case fails the events stream, then
  answers an actor list, and asserts the stream still reads down. A web
  walk, with the stub failing `?events` at once, asserts the same after
  the first reads answer. Each fails on main.
- After the fix, a stream that is heard again reads connected (a case).
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from a849e's findings on ticket
  560. The runs are in 560's Log. It changes the states ticket 559
  redefines, so it goes to 559's agent, right after 559 and 574. If
  559's change covers it, it closes with 559's commit named.
- 2027-01-02: seen in CI, by the console lead. Run 53240096095
  (jdegoes/shem fde4edd), properties-firefox on ubuntu-24.04 (job
  164878095364): ticket 560's `header-status.walk.ts`, "at 760px, lost
  (garbled)", timed out after 60 s waiting for the lost chip. "The
  chip read: ● connected". The stub's log shows the garbled
  `GET /?events`, then list reads (`/counter`, `/cart`) answered
  after it. The same case passed at 800 px in that run, so it is
  intermittent. Read as this ticket's bug (a read answering after the
  loss sets connected), not yet shown by a run of the fix. It keeps
  560's walk flaky on main until this ticket lands, so 575 goes right
  after 574.
