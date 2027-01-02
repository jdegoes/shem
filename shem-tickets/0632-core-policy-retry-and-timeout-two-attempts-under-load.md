---
id: 632
title: "core: properties/policy's retry-and-timeout case reached two attempts in 250 ms under load, not three"
state: closed
kind: bug
area: [core, tests]
assignee: agent-459
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: "fixed (the check): each case's timeout is fixed by order, short only where the model says it ends the call"
closed_by: agent-459
---

## Problem

Main's full verdict for core (agent-459, at 11b40c7f4, under core's
lock from 03:46 EST on 2027-01-02, beside Cloudflare's verdict and
Cluster's suite). No open ticket held it.

`npm run properties`' `properties/policy` failed one of its 87 cases:

```text
call: policy retry and timeout, callee always fails, key given,
sqlite, fault none
why: the outcome is timed out, not error; 2 distinct keys reached the
callee (2 attempts), not 3
```

The case retries an always-failing callee (attempts of 10 ms,
`ATTEMPT_MS`) under a 250 ms timeout (`TIMEOUT_MS`), and expects the
retries to run out, three attempts and an error, before the timeout.
Inference, not shown: under load, two attempts took the whole 250 ms,
so the timeout ended the call first. The check's expected outcome
depends on the machine's speed, where its model should say which of
the two the schedule reaches first from what happened.

Kept in `code/shem/evidence/ticket-632/`: `properties-policy.log.gz`
(the failure's output) and `suite-core-properties.log.gz`.

## To do

- Judge the case by what its attempts did: an error if the schedule
  ran out before the timeout fired, timed out if not, from the
  attempts' recorded times. Fail-first under load, with a mutant.
  (Done otherwise: the case fixes its order instead, by its timeout,
  below.)

## Found (2027-01-02)

The inference holds, shown by order. A scratch copy of the property ran
its timed cases with no fault, each attempt's start and the call's end
printed, with the process stopped 200 ms of every 202 (as a loaded
machine stops it). Five of its 12 cases failed, on all three sites. In
each, the call ended (timed out, or interrupted where the timeout was
the implementation's) after its second attempt started and before a
third: "call: policy retry and timeout, callee always fails, key given,
sqlite" started attempts at 222 and 445 ms and ended timed out at
665 ms. The outcome was a race between the schedule and a 250 ms
timeout. Kept in `order-old.txt`.

## Fix

The case fixes which of the two ends the call (`test/properties/
policy.ts`, `timeoutOf`), rather than judging a race afterwards:

- a case's timeout is short (250 ms) only where the model's outcome is
  the timeout's: a slow callee with no interruption. Its slow attempt
  is then held until the timeout interrupts it, never answering;
- everywhere else the timeout is 60 s, past the case's own 20 s limit,
  so it cannot fire: the schedule's attempts (three, then an error) or
  the interruption end the call whatever the load. A machine too slow
  for the case fails it by that limit, never passes it.

Fail-first, under the same stops: the new property's 14 timed cases all
passed (`order-new.txt`), and so did its whole callee-dies pass. Its
full run through the runner passed, 6 of 6. Mutants, each in a scratch
copy of the build (`mutants.txt`): an implementation's timeout never
applied fails the policies check alone (its held attempt times the
case out), and `Policy.retry` stopping after two attempts fails it
alone ("2 distinct keys ... not 3"). Unmutated, the copy passes.

## Log

- 2027-01-02: filed by agent-459, from main's full core verdict.
- 2027-01-02: fixed and closed by agent-459. The cause, by order: the
  250 ms timeout raced the schedule. Each case's timeout now fires only
  where the model says it ends the call.
- 2027-01-02: the fix's mutants, planted in scratch copies before, are
  a batch through runBatch in core's npm test:
  test/policy-timeout-mutants.mjs (impl-timeout-ignored and
  retry-short, each failing exactly policies).
