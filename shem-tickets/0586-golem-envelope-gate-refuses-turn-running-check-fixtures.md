---
id: 586
title: "Golem's envelope-gate refuses turn-running-check.mjs's oplog fixtures as raw `deliver` calls"
state: open
kind: bug
area: [shem-golem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

`code/shem-golem/scripts/envelope-gate.mjs`, which runs in `test.sh`'s
setup, fails on main. It has failed since fd2dd2f74 (ticket 495)
added `scripts/turn-running-check.mjs`. Run on main at b9c8f15d4
(`node scripts/envelope-gate.mjs`), it gives:

```text
not ok - envelope-gate: scripts/turn-running-check.mjs:26: `deliver`,
  an enveloped method, invoked without the envelope (envelope.mjs; the
  call from line 26)
not ok - envelope-gate: scripts/turn-running-check.mjs:31: (the same)
not ok - envelope-gate: scripts/turn-running-check.mjs:33: (the same)
```

Those lines call nothing. They build modelled oplog entries, for
example `{ invocation: { methodName: "deliver" } }`, which
`turn-running.mjs`'s reading is checked against. The gate takes any
line that names `methodName` together with an enveloped method's name
in a string literal to be an invocation. So each Golem setup reports
3 not ok: 433 ok and 3 not ok in ticket 561's landing rows,
2027-01-01, `/Users/john/.tmp/agent-a19-logs/r561/g-setup.log`,
lines 463 to 465.

## To do

Either the gate tells a modelled oplog entry from a call, or the three
lines go on `EXCEPTIONS` with their reason. The gate's rule is that
an exception matching no call is refused, so each one must match.
Whichever is chosen, the gate's mutants still have to be caught.

## Log

- 2027-01-01: filed by agent-a19f, from 561's Golem setup, as the
  coordinator directed: a failure on main that no ticket tracked.
