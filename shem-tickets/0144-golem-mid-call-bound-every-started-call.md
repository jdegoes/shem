---
id: 144
title: Golem's mid-call bound holds from every call's begin, a worker's and a submission's too
state: open
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-24
updated: 2026-12-25
decisions: [719, 776]
resolution: null
closed_by: null
---

## Problem

Decision 719's mid-call bound leaves two cases out.

- A call made by a caller in a function's worker gets no begin fence,
  so its bound is armed only at the writer's first lease read, about
  3.5 s in. A worker that freezes before then leaves the call unbounded.
  This is inferred from `src/shem-golem.ts` (`fence`, `lease`,
  `writerLost`).
- A kept call (a submission) is exempt from `writerLost`, so a
  submission whose worker freezes is never ended.

John does not accept "not covered" (the coordinator's ruling,
2026-12-24).

## Expected

The bound holds from a call's begin, whoever its caller is and however
long its caller has run, and for submissions too. A case that truly
cannot be bounded is proved so from the source and recorded.

## Plan

After ticket 139:

- Arm `writerSeen` wherever a run is known to begin for every caller.
- Settle what a submission's loss means for its holder: its receipt's
  record, and whoever attaches to it.

## Design (decision 776, approved 2026-12-25)

The coordinator took actor calls into this ticket too: an unbounded
actor call is the hang class decision 485 closed on the other
providers. Each path lands on its own, with a live check that freezes
its writer, a live control longer than the bound, and a live mutant.

- (a) A worker's call: the worker reads the call's lease before it
  forks the run, which arms the bound at its begin.
- (b) An actor call: the actor's begin of the invocation, and its
  watch's lease reads, are its writer's signs of life.
- (c) A submission: the actor's watch touches its running records; an
  attach or peek that finds the writer silent past the bound answers
  that reader the loss without storing it, so a later reader still gets
  the real end.

## Log

- 2026-12-25, (a) landed. `scripts/mid-call.mjs` MC-4 (a worker's call
  whose callee is busy from its first instant) and MC-5 (a worker's
  80 s call to a live callee). Runs mc-f2 and mc-f3 passed all five
  checks, the call lost after 68 s of silence. The live mutant
  `worker-call-unarmed` (run mc-wcu) was caught: the call answered only
  after the 108 s freeze. Run mc-f1 failed MC-4 on the harness alone
  (it looked for the word `Unconfirmed`, but the caller's text is the
  cause's first line, which names the reason by its detail), and
  mc-wcu's MC-1 read the inbox only after every call was in, once the
  slot was gone; both were fixed in the harness.

## Done when

- One check freezes a worker's call within its first second, and
  another freezes a submission's run. Each requires the end at the
  bound, with a mutant that removes the arming caught.
- Decision 719's limits, `code/shem-golem/README.md`, the website's
  Golem page and the guide are updated.
