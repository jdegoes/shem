---
id: 144
title: Golem's mid-call bound holds from every call's begin, a worker's and a submission's too
state: open
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-24
updated: 2026-12-24
decisions: [719]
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

## Done when

- One check freezes a worker's call within its first second, and
  another freezes a submission's run. Each requires the end at the
  bound, with a mutant that removes the arming caught.
- Decision 719's limits, `code/shem-golem/README.md`, the website's
  Golem page and the guide are updated.
