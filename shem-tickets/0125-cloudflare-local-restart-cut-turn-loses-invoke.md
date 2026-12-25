---
id: 125
title: "cloudflare-local: a turn cut by restart before its write loses its invoke (the caller hears Interrupted, the effect never happens)"
state: closed
kind: bug
area: [provider-cloudflare]
assignee: agent (tickets 125, 134, 33)
created: 2026-12-24
updated: 2026-12-24
decisions: [708, 725]
resolution: fixed
closed_by: 556fe2e6
---

## Problem

Found in ticket 32's `cut` work (decision 708, test/evict-cut.mjs EC-CF1).

The law: a turn that `shem restart` cuts has its work resumed, its effect once.
The guide's restart passage says so ("a call in flight is cut ... and its work
resumes"), and core RESTART2 keeps it.

What each provider does when `shem restart <actor> <key>` cuts a turn that is
under way and has not yet written:

- Golem (restart-actor-mid-turn): `golem agent interrupt` then `resume` replays
  the turn and finishes it. The caller hears its answer (1, one run), and the
  effect happens once.
- cloudflare-local (EC-CF1: a counter at 6, its `next` turn's storage write
  held, the object evicted):
  - `cut` is true;
  - the caller hears `409 {"interrupted":true}`;
  - the restored object stores nothing for the cut turn, which never runs again;
  - the next `next` gives 7 from the stored 6, so the effect happened zero
    times;
  - only a retry with the same Idempotency-Key applies it, once.

The cause: the inbound invoke is stored only by its first turn's write, so an
eviction before that write loses the invoke along with the turn's memory. A call
already stored is not affected: one waiting on a function (EC-CF3, CLI-CF5)
reconnects and hears its real end.

Until this ticket lands, the guide lists the behaviour as a known defect against
the law. EC-CF1 asserts today's behaviour, and its comment says it flips to the
law once this lands.

## Fix options

- (a1) The object stores the inbound invoke (its handle, wire and caller) before
  running its first turn, in a write of its own. A restored object then finds it
  and runs the turn again.
  - Cost: one more storage write per invoke, to be measured against the turn's
    own write.
  - Folding the record into that same write does not help: the defect is that
    this write is lost.
- (a2) The Worker re-sends the invoke, with the same handle, when its request to
  the object fails before any answer has begun. The object's dedupe by handle
  and by its per-sender mark makes a second delivery of an applied invoke
  harmless.
  - Risk: it rests on the Worker telling "failed before any answer" from
    "answered, then cut", which needs the reconnect logic /reattach uses today.
  - A Worker that dies itself loses the re-send; (a1) does not have that gap.

## Done when

- EC-CF1 asserts the law: the caller hears 7, the effect happens once, and the
  object is restored.
- The guide's and the per-provider table's defect notes are removed.
- Mutants are caught by EC-CF1: the invoke not stored before the turn (a1), or
  not re-sent (a2).

## Log

- 2026-12-24: fixed by option (a1), decision 725. Root cause, from
  source: `ShemActor.call` (src/shem-cloudflare.ts) handed a caller's
  invoke to `deliverRetrying` in memory only, and the first durable
  trace of it was its turn's own commit; `reattach` then found no
  `callerOf(handle)` and no kept end, and answered Interrupted. Now:
  - `deliverRetrying`, for a caller that reconnects (`numbered`, an
    `ext-` handle), stores the invoke with its caller's lease as a kept
    trigger (`ktrig:<handle>`, a write of its own) before the turn, and
    delivers it as that kept trigger, so the turn's commit deletes it
    (one more put per such invoke; its delete rides the turn's write).
    A refused keep is retried as a refused turn is.
  - `reattach` applies a kept invoke first (`resumeKept`, its kept
    record deciding under the lock), so the reconnected caller hears its
    real end; the alarm's `retryTriggers` (set on the object's first
    request by `checkScan`) applies it too, skipping one being delivered
    here, and restores its lease.
  - A caller's interruption drops a kept invoke not yet applied
    (`dropKept`, in `stopInvocation`, `interrupt` and `retryStops`),
    unless it is being delivered here (`opening`), when it is applied
    first and the interruption ends it, as on memory (room-waits RW-CF3).
- Tests: EC-CF1 asserts the law (cut true, the caller hears 7, the
  object restored, the next call 8); refused-turn.mjs RG-CF: a caller
  that leaves while its turn is refused has nothing applied once the
  storage recovers. Mutants in test/evict-cut-mutants.mjs, each seen
  caught in its check's own words: `invoke-not-kept` and
  `kept-not-resumed` by EC-CF1 ("the cut turn's caller hears its real
  end"), `kept-not-dropped` by RG-CF ("the invoke its caller left is
  still kept"); the three earlier mutants still caught. The harness
  now copies into `.mut-evict-cut/`: test/mutant-run.mjs deletes `.mut`
  whole as it ends, and check-seed-mutants's did so under a running
  evict-cut copy in a loaded run.
- shem-cloudflare `npm test`: all 322 passed (104 files);
  `npm run properties`: all 32 passed (20 files). A first `npm test`
  run was discarded: the source was edited while it ran.
- The guide's restart passage, the website's CLI guide and the
  package README no longer list a defect.
