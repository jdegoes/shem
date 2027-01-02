---
id: 601
title: "A fenced write ends its call as \"the implementation failed unexpectedly\", and the HTTP client hears a defect as a die, not interruption"
state: open
kind: bug
area: [provider-cluster, core, http]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Found by ticket 592's latch (SR3, `test/self-retake-held.ts` in
`code/shem-cluster`, WIP 57551c305 on `ticket-592-parked-turn`). The
latch refuses the call entity's record of its 41st element as a write
at a stale generation is refused. On main and on the 554 branch alike
the client's stream then ends with:

```json
{"defect":"the implementation failed unexpectedly"}
```

The second turn applied (the tally 41), and its element was never
heard. The delivery-safety law holds, because a defect end leaves the
outcome unknown. But two things are wrong:

- **The label.** A fenced write is a lease loss, not a crash of the
  implementation. Cluster throws `Fenced` (`src/shem-cluster.ts`), the
  entity stops, and the HTTP router's `endOf` (`code/shem/src/shem/Http.ts`)
  maps any failure that is not interruption-only to "the implementation
  failed unexpectedly". The caller is told its implementation crashed
  when it did not.
- **The client's decode.** The guide (`code/shem/src/shem/README.md`)
  says a crashed implementation is reported as a defect and its call
  ends as interrupted (decision 636), and that an actor's call hears a
  callee's defect as interruption. `Http.provider`'s stream decode
  instead turns a `{"defect": ...}` end into `Effect.die`. What the
  guide says and what the client does differ.

## To do

- Decide what a fenced write ends a call with: interrupted, or an
  `Unavailable` end with its `ran` value (the turn may have applied, so
  `ran` is not `false`). Make it the same on every provider that fences
  (Cluster, and each other provider's equivalent of a lost lease).
- Make the HTTP client decode an end as the guide says, or change the
  guide's words to what the client does, with the reason; one of them,
  not both left as they are.
- A test per provider that a fenced write's call ends as decided, and
  an HTTP client test of the decode.

## Notes

- Filed by decision of the coordinator (2027-01-01), for after ticket
  592.
- Ticket 600 (a call that heard its elements but never its end, under
  load) may be related; unverified.

## Log

- 2027-01-01: filed from ticket 592's latch.
