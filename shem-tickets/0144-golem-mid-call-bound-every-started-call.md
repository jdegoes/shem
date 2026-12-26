---
id: 144
title: Golem's mid-call bound holds from every call's begin, a worker's and a submission's too
state: closed
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-24
updated: 2026-12-25
decisions: [719, 776, 781]
resolution: fixed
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
- 2026-12-25, (b) landed. `mid-call.mjs` MC-6 (a router's actor call
  whose one turn blocks its actor's event loop for 108 s) and MC-7 (a
  router's actor call whose actor waits 80 s for its own call). Runs
  mc-g5 and mc-g2 passed every check, MC-6 lost after 68 s of
  silence. Live mutants: `actor-call-unarmed` (run mc-acu) left MC-6
  unanswered until the turn was over, and `actor-watch-not-life` (run
  mc-awn) cut MC-7 at the bound. Run mc-g1 failed: a server-wide stall
  of about 10 s fenced five live calls (recorded in ticket 153), and
  MC-6's calibration, which also made its actor, sized the turn eleven
  times too short. Runs mc-g3 and mc-g4 failed on MC-6's harness alone
  (a `next` sent a body, and a 4-round calibration was mostly the
  call's own time); each was fixed in the harness. An actor's agent
  also gives each call it writes to a sign of life on any wire it runs,
  at most every 4 s (`heartbeat`, decision 781), so that a live agent
  whose watch's timer waits behind other wires is not taken for lost.
- 2026-12-25, (c) landed. A submission's actor reads its record's lease
  as the writer at the invocation's begin, at each look of its watch
  (armed while a submitted invocation runs) and at each beat. `admit`,
  `attach` and `peek` answer a writer silent for `MID_CALL_BOUND` the
  loss (`recordSeen`) without storing it. A router's attach whose first
  look waits its `ATTACH_BOUND` behind a busy actor peeks the record
  before it answers "still running". `mid-call.mjs` MC-8 (a 158 s turn
  submitted, attached 71 s in: 500 `Unconfirmed` for the actor, then
  its real end once the turn is over) and MC-9 (an 80 s submission
  unattached until 72 s in: 200). Runs mc-h1 and mc-h2 passed every check. Live
  mutants caught: `record-unbounded` (run mc-rub), `record-loss-stored-peek`
  (run mc-rls), `record-untouched` (run mc-rut).
- Left as it is: a call that streams or receives, re-attached while its
  actor is busy past `ATTACH_BOUND`, still hears "still running", since
  a peek does not read the elements. An actor's call of a function is
  ticket 146.
- 2026-12-25, rebased onto main with ticket 126: run mc-h3 passed every
  check. Golem's setup part (run setup-l1) failed `wire-shapes-current`:
  (b) had added `lease`'s `writer` without a bump of `PROTOCOL`, so the
  protocol is now 7 (decision 795), and (b)'s `dist/wire-bodies.js` was
  committed stale (6aa091ea, decision 790). Neither commit had been
  through the setup part.
- 2026-12-25, a regression: Golem shared's DR-5 failed on 8237a9d4. A
  bisect of DR-5 alone failed on 8237a9d4, 55d1da63 and 1fa32a8f. From
  the code (inferred, not bisected further), (b) caused it: an actor
  gave its signs of life only as a wire started, and a live turn whose
  one send was held 90 s was cut. Fixed by decision 802: a sign of life
  before each host call a turn awaits (`src/turn-beat.ts`), checked
  statically by `scripts/turn-beat-check.mjs`. MC-10 checks a live
  turn of two sends held 60 s each, `FIRST_START`, and the mutant
  `turn-beat-dropped` must fail it. DR-5's hold is 30 s. Landings that
  change Golem's source now run the shared and latency parts too.

## Done when

- One check freezes a worker's call within its first second, and
  another freezes a submission's run. Each requires the end at the
  bound, with a mutant that removes the arming caught.
- Decision 719's limits, `code/shem-golem/README.md`, the website's
  Golem page and the guide are updated.
