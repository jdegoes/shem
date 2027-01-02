---
id: 586
title: "Golem's envelope-gate refuses turn-running-check.mjs's oplog fixtures as raw `deliver` calls"
state: closed
kind: bug
area: [shem-golem, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823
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

## Fix

The gate now recognises the forms an invocation takes, not a line's
words (`invocationForm`, the coordinator, 2027-01-01: no exemption for
the file):

- The CLI's: an argv's `"invoke"`, or `agent invoke` in shell text.
- Golem's REST invoke-agent: its path, or a body that names both
  `agentTypeName` and `methodName`, within 3 lines of each other.
- A helper of a script's own: a call of a function named for invoke.

A modelled oplog entry, `{ invocation: { methodName: "deliver" } }`,
is none of these. Six exceptions that matched only a line's words went
too, as the gate refuses an exception that matches no call: oplog reads
in `cards-calls-check.mjs`, `resend-ended.mjs` and
`scripts-check.mjs`, and three of the fake golem CLI's answers in
`deploy-lib.mjs`. Five remain, each a call in one of the forms.

- Its own cases (`CASES`), run every time: a modelled entry and an
  enveloped helper call pass; the CLI's argv and shell forms, a REST
  body (on one line and split) and a raw helper call are each named.
- Its mutant `words-not-forms`, the trigger by words as before, fails
  the modelled-entry case. The four mutants it had are still caught.
- Fail-first: on main at f408e9d4f the gate gave these 3 not ok
  (`turn-running-check.mjs` lines 26, 31 and 33). With the fix it gives
  none, over 205 files.

## Log

- 2027-01-01: filed by agent-a19f, from 561's Golem setup, as the
  coordinator directed: a failure on main that no ticket tracked.
- 2027-01-01: fixed and closed (agent a823): the gate reads invocation
  forms, not words.
