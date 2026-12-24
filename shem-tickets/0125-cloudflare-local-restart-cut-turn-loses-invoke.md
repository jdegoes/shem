---
id: 125
title: "cloudflare-local: a turn cut by restart before its write loses its invoke (the caller hears Interrupted, the effect never happens)"
state: open
kind: bug
area: [provider-cloudflare]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [708]
resolution: null
closed_by: null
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
