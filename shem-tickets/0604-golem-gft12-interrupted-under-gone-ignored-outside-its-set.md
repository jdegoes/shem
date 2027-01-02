---
id: 604
title: "Golem: GFT12 ended \"All fibers interrupted without error\" in F4's confirm take, outside gone-ignored's set"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 118's F4 confirm pass (agent-aaa7914e, take C2, tree f6f3cdab4,
the suite lock held from 00:04:09 to 00:29:26 on 2027-01-02) ran each
function-table mutant behind a control that passed. Six of C2's seven
judges passed exactly. `gone-ignored` was caught by its check, GFT14,
but also failed GFT12, outside its set:

```text
not ok - GFT12 a run whose first caller goes away while a call is
  attached goes on: the attached call hears its end, and the same key
  the kept end: All fibers interrupted without error
```

The mutant cannot reach GFT12 by what it changes. It makes
`ownerCheck`'s `gone` always false (`src/shem-golem.ts` line 3067 at
f6f3cdab4), so a look that finds the run's worker missing is not taken
for a gone run. If GFT12 ever met such a look, the unmutated code would
mark its run gone and end the attached call `Unconfirmed`, so GFT12
would fail in the control too. The controls of C1 and C2 passed GFT12,
and `gone-ignored`'s two earlier takes (`f4-sets` C and E) failed only
GFT14. So the interruption is not the mutant's. It is a GFT12 failure
of its own, under load: the server's slowest router poll was 7429 ms,
with 12 polls of a second or more.

No ticket held it (ticket 311's "All fibers interrupted" is
Cluster's).

Kept in `code/shem-golem/evidence/ticket-604/`: `gone-ignored.out.gz`
(the take's output) and `gone-ignored-server.log.gz` (its server log).

## Unverified

- Which of GFT12's awaits was interrupted: the leaver's call, the
  attached stream, or the second caller of the same key. The output
  names none.
- Whether the interruption is a Golem invocation cut under load, or a
  call of the check's own ended by its caller.

## To do

- Read the server log for GFT12's run (`id("12")`) and find the
  interrupted invocation and why it ended. Fix it, or show it is the
  check's. If Golem interrupted it, write a report for John's folder.
- Until then, F4's set for `gone-ignored` stays `["GFT14 …"]`, its
  recorded one; the judge's words are not widened to fit.

## Log

- 2027-01-02: filed by agent-aaa7914e, from F4's confirm take C2: a
  failure outside a mutant's set that no ticket held.
- 2027-01-02: agent-a19f read the server log (UTC times; scripts kept
  out of the repo). What the log shows:
  - GFT12's run never got past `holding(a)`: no `ftstream` call, no
    `-leave` note set. Its only routes are the leaver (`/shem/fn/ftleaver`,
    05:16:52.87) and two gets of the note `ft-1798866970-12-held`
    (05:16:52.87 and 05:16:54.83). GFT13's first call came at 05:17:51.
  - The second get's router, `ShemHttp()[0632048e-…]` (key f97d3a84),
    claimed slot `ShemInbox("pool-3-9")` at 05:16:55.13 and sent the
    call at 05:16:55.5. Its polls reached the inbox at 05:17:01.36 and
    then at 05:17:14.14: 12.8 s apart, past `CALLER_LEASE` (10 s).
  - Between the first poll's answer (05:17:02.58) and the next poll's
    invoke (05:17:11.73), the router made about a dozen host calls, each
    0.2 s to 1.7 s at a load average of 18.9 to 45.3: an agent-metadata
    read (05:17:03.27), the cancel look (`get_self_metadata` and
    `search-oplog`, 05:17:05.02 to 05:17:05.38), the traced-only
    slow-poll hand-off's client and invoke (05:17:06.70 to 05:17:07.89),
    and a fresh inbox client for the poll (`get-environment`,
    `get_agent_type`, `wasm-rpc::new`, `activate`, 05:17:09.79 to
    05:17:11.07).
  - The note's agent took its invoke at 05:16:56.73 and made three
    inbox calls (leases d7c70ce1, 2caee3dd and 4b04c2a4, the last from
    05:17:11.21 to 05:17:12.54) before its fire-and-forget at 05:17:14.27.
    The router stored success at 05:17:43.20. The client heard
    interruption.
  - Inferred, not seen (Shem's own lines are not in Golem's log): the
    interrupt is the caller lease's fence. The call had no elements, its
    router was live, and its slot was not freed, so the lapse is the
    only source of an `Interrupt` end that fits the 12.8 s gap. Golem
    did nothing wrong here: it was slow, not wrong. No report for John.
  - The order is already forced: LS-1 (`scripts/leases.mjs`) stalls a
    router past its lease with `x-shem-test-stall`, and the router
    answers interruption. That is the lease rule the Golem README states
    ("a call whose caller has not polled for 10 s is fenced, whether or
    not Golem still runs that caller"). GFT12 met it without a stall
    header: its router's own turn took 12.8 s.
  - What is Shem's: a router renews its lease only by its poll, and its
    turn puts its cancel look, the traced-only slow-poll hand-off and a
    fresh client per poll in series before that poll. Each holds the
    router's whole instance. Cluster's caller renews from a fiber of its
    own, so a live caller there is not fenced by its own work (inferred
    from the code, not measured). Whether a live router slowed by load
    may be fenced at all is the lease rule's question, asked of the
    coordinator; the ticket stays open until it is ruled.
