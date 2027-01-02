---
id: 599
title: "Console: a refresh doesn't ask a spent events stream again"
state: open
kind: bug
area: [console, web, tui]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Found by ticket 575's agent, on branch `console-events-down-575`.
Ticket 575 keeps the connection state the events stream's own: a read
that answers while the stream is down no longer sets "connected". That
is right. But a stream that is spent (its tries have run out, or it
never answered in a form the console reads, like the garbled case)
is never asked again. R (the terminal) and the page's refresh re-read
the list, not the views' streams. So once 575 lands, such a chip stays
lost for good, even when every read answers, until the user changes
view.

Before 575 the chip read "connected" in this state, which was wrong:
the stream was gone. So this is not a regression in what the chip
says, but the user has no way to recover the stream in place.

This was read from 575's branch and its `host.test.ts` failure, not
yet shown on main.

## Expected

A refresh the user asks for (R in the terminal, the page's refresh in
the web console) also asks a spent events stream again, once. The
chip reads "reconnecting" until that ask is answered, then
"connected", or "lost" again with the new reason. A stream that isn't
spent is left alone. Its waits are ticket 575's and 580's. A refresh
never resets 580's proof-of-life rule: a stream asked again by a
refresh still has to prove alive before its backoff resets.

## Done when

- Fail-first, on main after 575 lands:
  - a unit case where the stream is spent and reads answer: after a
    refresh, the stub is asked for `?events` once more, and the state
    goes reconnecting, then connected;
  - the same in a terminal integration case (R) and a web walk (the
    page's refresh) over 560's garbled stub, where after the stub
    answers properly, the chip reads "● connected".
  Each fails on main.
- A refresh while the stream isn't spent asks nothing more; a unit
  case counts the asks.
- The Shem guide and the website's console guide say what a refresh
  does for a lost stream.
- The changed tiers pass through the runner (`--changed origin/main`),
  then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from ticket 575's agent's
  finding. Part (a) of that finding, a read that answers waking a
  stream that is waiting, stays in 575 (decision 1282). This is part
  (b). It shares 575's and 580's backoff, so it's planned for their
  agent after 580.
