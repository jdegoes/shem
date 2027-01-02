---
id: 633
title: "Golem: beat-replay's BR-2 again: its worker never named in its TriggerLog within 153 s, after ticket 485's fix"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 118 F4's retake (`f4-rr3`, tree 2ac3f434e, under the suite
lock) failed its latency control, so the take recorded no sets. One of
its two failures was:

> not ok - BR-2 after-join: br2-1798882890 x-shem-test-beat-hold:
> after-join;'s worker never named in its TriggerLog within 153000 ms,
> its call unanswered

Ticket 485 fixed this message's cause (decision 1088): a first call
answered 503 NotStarted, ran false, and was never sent again. This time
the output has no "not started ... sent again" line for BR-2. Golem's
log shows the TriggerLog agent `br2-1798882890 ...` was made at
09:51:39.99, its init stored, and its connections dropped at
09:51:40.00. Within the 153 s that followed, no record named the
worker. The server was at about 40 GiB RSS by then (`golem-server:
RSS by check`: await-watch 17.3 to 37.9 GiB, mid-call 37.9 to
40.8 GiB). Whether the call was ever delivered to a worker is not yet
read from the log; that is the first step.

The other failure, in await-watch-reuse, is 1 of 64 calls answered 409
`{"interrupted":true}`. That is ticket 616's shape (a router at work
past its caller lease has its call fenced), unverified for this call.

## Plan

1. Read the server log for BR-2's call. Find where the router's call
   went after the TriggerLog was made: a worker picked, a NotStarted, or
   nothing.
2. If it is Golem's under memory pressure, package it for John (no
   emulation). If it is Shem's, fix it with its mutant.

## Evidence

- `code/shem-golem/evidence/ticket-633/f4-rr3-latency.out.gz`: the
  latency control's output.
- `code/shem-golem/evidence/ticket-633/f4-rr3-latency-server.log.gz`:
  Golem's server log for that run.

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e from F4's `f4-rr3`
  retake, whose latency control failed.
