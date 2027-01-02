---
id: 599
title: "Console: a spent events stream is never asked again in time"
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

- A spent stream is asked again at a slow fixed cadence, every 60 s,
  one attempt each, with no key pressed. A console left open on a
  dashboard through a brief outage comes back by itself. The header
  says so: "lost · retrying every 60 s".
- A refresh the user asks for already asks a spent stream at once,
  from ticket 575 (its client-side park and `tracked.refresh()`). The
  cadence is a second wake of that same park, a timer, and a refresh
  starts the cadence again from then.
- While an attempt is in flight, the chip reads "reconnecting". Then it
  reads "connected", or "lost · retrying every 60 s" again with the new
  reason.
- Ticket 580's proof-of-life rule decides whether a stream asked again
  counts as back: it resets the backoff only once it has proven alive.
  A stream that opens and drops again stays spent, on the cadence.
- A stream that isn't spent is left alone. Its waits are ticket 575's
  and 580's.

## Done when

- Fail-first, on main after 575 and 580 land:
  - a unit case, with a test clock: after the tries are spent and the
    stub recovers, the state returns to connected within one cadence,
    with no refresh;
  - a unit case, with a test clock: with the stub still broken, exactly
    one `?events` request goes out per cadence, over several cadences;
  - a unit case: after a refresh, the stub is asked at once, and the
    next cadence attempt comes 60 s after the refresh;
  - a web walk over 560's garbled stub where, once the stub answers
    properly, the chip reads "● connected" within one cadence with no
    key pressed.
  Each fails on main.
- The header's copy "lost · retrying every 60 s" is in both hosts,
  within the header's width rules (ticket 560).
- The Shem guide and the website's console guide say what a lost
  stream does, and what a refresh adds.
- The changed tiers pass through the runner (`--changed origin/main`),
  then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from ticket 575's agent's
  finding. Part (a) of that finding, a read that answers waking a
  stream that is waiting, stays in 575 (decision 1282). This is part
  (b). It shares 575's and 580's backoff, so it's planned for their
  agent after 580.
- 2027-01-02: widened on the coordinator's review. A spent stream is
  also asked again every 60 s with no key pressed, so a console left
  open overnight recovers by itself. Its header says "lost · retrying
  every 60 s", and 580's proof-of-life rule decides when it's back.
  Now planned after 575 and 580.
- 2027-01-02: narrowed. The refresh part moved into ticket 575, which
  needs it. 575's `tui/host.test.ts:206` (a dropped connection
  resumes on R) can't pass without it: a first ask refused while Shem
  is down is spent at once, like the garbled case. This ticket keeps
  the 60 s cadence, as a timer wake on 575's park.
