---
id: 425
title: "A function run's key or port is freed before the run has ended: a left keyed call, a lost Cloudflare run, Golem past FIRST_START"
state: closed
kind: bug
area: [core, provider-cluster, provider-cloudflare, provider-golem]
assignee: agent a823
created: 2026-12-31
updated: 2026-12-31
decisions: [391, 868, 1059]
resolution: fixed
closed_by: decision 1059
---

## Problem

Found by ticket 147's search of the providers (the coordinator asked
for it before 147's landing). Ticket 147 makes a call that its caller's
interruption stops stay held until its interrupted run has ended. On
the in-process system the port is held, and on Cloudflare the function
object's keys are kept. Cluster's `Run` was already answered only after
`Fiber.await`, and Golem's owner already waited for the call's
interrupted end (`FIRST_START`, DR-8).

Two paths still let a second run begin while the first is still in an
uninterruptible part, such as a WorkspaceLocal write. Both are read in
the code. No check has shown either yet:

- **A call one per key whose every caller left** (decision 868). On the
  in-process system, `fnCallerLeft` (`internal/local.ts`) takes the
  key's mark out of `fnRuns` at once. Only its port waits for the end
  (ticket 147). On Cluster, `leave()` (`ShemFn`) interrupts the fiber
  without waiting and tells the table `Ended` "left" at once. On both,
  the next call of the key claims the key and starts a run while the
  left run's uninterruptible part still runs. The two providers agree,
  so this is not a difference between providers. But "one run per key"
  holds only for interruptible runs.
- **Cloudflare, a run whose object was lost mid-answer** (`lost()`,
  ticket 17). The run is taken out and its fiber interrupted without
  waiting. The call starts again after 100 ms to 5 s, whether or not
  the old fiber has ended.
- **Golem, an interrupted call's end not heard within `FIRST_START`**
  (60 s, DR-8). The owner waits for the call's interrupted end, but past
  `FIRST_START` it frees the call's input slot all the same, with a
  warning, while the call may still be running. The bound is chosen,
  not measured (no bound exists for "an interrupt is heard").

All three free a key or a port before the run has ended (the
coordinator, 2026-12-31). By decision 391, local and the three
providers need one rule, and this ticket decides it once.

## Expected

One rule, on every provider and in process. A candidate (the
coordinator): a key or a port is freed only when the run has ended,
and a lost or unknown end is reported, never assumed. It is to be
weighed against "hangs are horrendous": no wait may be unbounded
without a report, so a run whose end never comes must be said to be
so, by name, and not waited on in silence.

## Done when

- The rule is decided and logged, and each of the three paths, with
  any other the search for it finds, follows it.
- Each fixed path has a deterministic check, with a latch-held
  uninterruptible part as in `test/ticket147.ts`, and a mutant that
  puts back the old order.

## Log

- 2026-12-31: filed from ticket 147's provider search (agent a823).
- 2026-12-31: Golem's release past `FIRST_START` added (the
  coordinator), and the ticket made the one rule for every provider.
  Next for agent a823, after ticket 147 lands and ticket 405's stage 2.
- 2026-12-31: the rule ruled (the coordinator). A function run keeps
  everything it claimed until it has ended, its uninterruptible part
  included. An end that does not come within the provider's mid-call
  bound is reported at each bound. A caller that needs what the run
  holds ends `Unavailable` (`RunUnended`, `ran: false`) within one
  bound. Local gets a mid-call bound as a configured parameter, and
  `stop()` waits. Cluster's termination wait is to be verified from
  Effect Cluster's source. Each provider is one commit, then the
  decision, with a verdict of its own.
- 2026-12-31: keyed calls on Golem and Cloudflare, settled first.
  Neither keeps a function's table of calls by key: there is no
  `callOnce` on their providers (Golem's is ticket 118's F4), so a call
  with a key its caller gave runs as an ordinary call (`throughTable`'s
  `direct`, in `internal/launch.ts`). There is no key mark to free, so
  the rule's key half does not apply there until a table comes. The
  port and slot half does: Golem's G1 and Cloudflare's F1 and F2.
- 2026-12-31: Effect Cluster's termination, read from its source
  (`effect/src/cluster/internal/entityManager.ts`, the entity's scope
  finalizer):
  - on termination it sends `Interrupt` to each delivered request
    annotated `InterruptOnTermination`, then waits for the handlers'
    end (`endLatch`), bounded by `entityTerminationTimeout` (5 s in
    Shem's runner config) or a forced close;
  - Shem's `ShemFn` runs a call's run in a fiber of its own (`run`, the
    provider's `fibers`), not as the `Run` handler. The handler only
    awaits it (`Fiber.await`), so interrupting the handler does not
    interrupt the run, and the entity's drain ends without waiting for
    it;
  - a terminated entity whose runner still lives (its shard moved)
    leaves its run running, its writes fenced but its other effects
    not. The `Run` message is replayed on the shard's next runner, a
    second run beside the first. C5 breaks the rule, so it is fixed in
    Cluster's commit.
  - (The provider's own close does wait: `Fiber.interruptAll` of
    `fibers`, without a report.)
- 2026-12-31: core's commit (memory and SQLite).
  - `ShemProvider.MidCallBound` is new: a `Context.Reference`, 30
    seconds by default, chosen and stated.
  - `RunUnended` is a new `Unavailable` reason, with the report's
    words in `runUnendedWords`.
  - L2: a cut call's port is reported at each bound until it ends.
  - L3: a call one per key whose every caller left keeps its key's
    mark until its run has ended. A call of the key meanwhile waits,
    and runs after the end, or ends `RunUnended` after one bound of its
    own wait.
  - L5: the provider's `stop()` waits for every run's end, reporting
    each, and the Layer's release awaits it.
  - `test/ticket425.ts` (T425-1 to 3) passes. Its mutants
    (`test/ticket425-mutants.mjs`) are each caught exactly:
    key-freed-at-once by T425-2, stop-returns-early by T425-3, and
    unreported by T425-1 and T425-3.
  - 147's mutant edit is updated to the new `cutCall`.
  - Through the runner: ticket425, ticket147, function-table,
    adversarial109 and rerun-one-run (28 ok), and the bookkeeping,
    interrupts and function-table properties (14 passed). The guide,
    the website (providers and memory-sqlite) and the output schema are
    updated.
- 2026-12-31: Cluster part. C3: a call one per key whose every caller
  left (`leave`) tells its table "left" only once its run has ended,
  reported at each mid-call bound until then ("its key stays held"); a
  call attaching to it in that time waits at most the bound for the
  end, then hears `unended:<words>` and ends `Unavailable` `RunUnended`,
  `ran: false`, as do the calls attached to it. A cut call's
  interruption and the provider's stop (`Fiber.interruptAll`) are
  reported the same way. `runUnendedWords` is exported from
  `shem/provider`. Checks `test/ticket425.ts`: T425-C1 (the key held, a
  next call `RunUnended` after a bound, a call after the end the key's
  second run) and T425-C2 (the provider's stop waits, reported); its
  test answers a poll for news within 200 ms (`testing.pollWait`), as a
  caller's mid-call bound counts unanswered polls and the default bound
  is over the default poll wait. Mutants `test/ticket425-mutants.mjs`:
  key-told-at-once, attach-unbounded, unreported.
- 2026-12-31: C4 and C5 reduce to the provider's stop on one node. A
  rerun after a refused count happens only once its entity has ended,
  and an entity ends only in its runner's stop (a single-node cluster
  moves no shard off a live runner, decisions 799 and 800), which the
  provider's stop precedes and waits on (decision 220; T425-C2). A
  finalizer in the `ShemFn` entity that waited for its run was tried
  and dropped: Effect Cluster's shard release on a runner's close does
  not wait for an entity's finalizers past its termination timeout
  (5 s), so the runner's close returned with the run still in its part
  (the check written for it, run 2026-12-31 08:5x, closed in 7.5 s
  while the finalizer still waited). Nothing on one node reaches that
  path; on several nodes it would, which is out of v1's scope.
- 2026-12-31: Cloudflare part. F1: a call its caller stopped (ticket
  147's path) is said at each mid-call bound until its run has ended
  (`stopReported`, "its call stays held"). F2: a run whose object was
  lost mid-answer (`lost()`) is `ending` until its fiber has ended,
  said at each bound, and only then run again; before, it ran again
  after its pause (100 ms to 5 s) beside the first. No caller waits on
  either on Cloudflare (a stopped call is forgotten; a lost one is run
  again for its own caller), so no `RunUnended` is answered there.
  Checks `test/ticket425.mjs` (T425-CF1, T425-CF2; CF2's object fails
  its ask as a reset does, marked retryable: Miniflare marks its own
  `abort` remote and not retryable, unlike Cloudflare's resets).
  Mutants `test/ticket425-mutants.mjs`: lost-reruns-at-once and
  unreported, each caught in its own words; 147's mutant re-aimed at
  its line as changed.
- 2026-12-31: Golem part (G1). An owner that interrupted a call waits
  for the call's end with no bound, its input slot held, and says so at
  each `MID_CALL_BOUND` (in 5 s sleeps: Golem traps an ephemeral
  agent's one sleep past 60 s); before, past `FIRST_START` it released
  the slot all the same. DR-8 (`scripts/deletion-replay.mjs`) holds the
  latch past the bound and checks the line and the slot; its mutant
  `slot-released-past-bound` (receipt-retention-mutants.mjs) puts the
  release back. The owner's own caller may take it as lost past the
  bound (decision 719) while it waits; DR-8 takes either end.
- 2026-12-31: closed (decision 1059): every provider's part is in, the
  waiter's bound counted from the run's leaving where it is held.
