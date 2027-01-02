---
id: 590
title: "Core's input-bound IB1 and IB2 (memory) timed out at their fixed 60 s under load"
state: open
kind: test
area: [shem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In core's `npm test` (step 47, `node test/run.mjs`), `test/input-bound.ts`
failed two of its nine checks. The run was ticket 581's landing run at
3dce1fadc, about 22:22 on 2027-01-01, with a machine load average
of about 26 to 30:

```text
not ok - IB1 memory: a caller in Effect code sending to an actor whose
  turns wait takes no more from its input once the actor holds 10,000
  of it
  Cause([Fail(TimeoutError: Operation timed out after '1m')])
not ok - IB2 memory: through an actor relaying to an actor, every
  stream holds at most 10,000 unapplied, both ways
  Cause([Fail(TimeoutError: Operation timed out after '1m')])
```

IB3 to IB9 passed in the same file, and the runner's line reads
"FAILED: exited with an error (171.1 s, CPU 66.2 s, longest silence
61.7 s)". The bound is the file's own wall of 60 seconds for each
check (`check`, `Effect.timeout(..., "60 seconds")`). It is not a
judgement of progress. In ticket 563's run an hour earlier, on the same
machine, the file passed in 93.8 s.

## Unverified

- Whether IB1 and IB2 were still progressing, slowly, at 60 s, or had
  stopped. The output says neither. A hang here would be ticket 111's
  law broken, so the check should say which of the two it saw.

## To do

Judge IB1 and IB2 by progress, not by a fixed wall, as ticket 457 did
for Cluster's checks. When they fail, they should say how much was
taken and how far the actor had got.

## Evidence

- `code/shem/evidence/ticket-590/input-bound.log.gz`: the file's whole
  output, from the runner's kept failure folder.

## Log

- 2027-01-01: filed by agent-a19f, from 581's landing run: a failure no
  ticket tracked. 581's change (`longFetch`'s choice by runtime) does
  not reach the memory provider that IB1 and IB2 use.
