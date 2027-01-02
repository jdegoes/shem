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
