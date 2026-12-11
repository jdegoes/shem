---
id: 30
title: "Cluster: an actor whose runner dies before its sends are saved keeps them unsent for good"
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: []
resolution: fixed
closed_by: bb63da3
---

## Problem

Seen on a real cluster, in `test/ticket27-end.ts`'s soak (three runners
on one SQLite file, one SIGKILLed at a run's end): one forwarded call in
roughly every other run never ended. A per-call deadline that prints the
call's state (`test/ticket27-diagnose.ts`) and a debug log of every send
showed it: the call's actor ran on the runner that was killed. It had
applied its function's last element and end, its turn was saved (the
snapshot's outbox held its last element and its end to the caller), and
the message that made the turn was answered. The element was saved, and
the end's send was under way when the runner died, killed by another
actor's insert. Nothing was left unprocessed, so nothing ever reached
the actor again.

`Deliver` (and `DeliverLater`) answered as soon as the turn was saved.
Sends left in an actor's outbox go again when the actor is restored, but
a runner restores an actor only when a message reaches it, or when it
starts hosting the actor's type and wakes each stored actor whose outbox
holds sends. The runners still alive had started long before, and an
actor that has forwarded its function's end gets nothing more, so the
end stayed unsent and the caller waited for ever. (Over a store without
`ids` a persisted `Wake` guarded each sending turn; with SQLite's store,
which has `ids`, nothing did.)

## Expected

An actor whose runner died between its turn's save and its sends sends
them again, from whichever runner holds it next, without another
message having to reach it.

## Plan

A runner that takes shards over (it checks `Sharding.hasShardId` once
a second, on the real clock) wakes the stored actors of those shards
whose outboxes hold sends, with the persisted `Wake` hosting a type
already sends (`wakeStored`, under an id of the actor and its first
send, so a wake again of the same outbox is the same message). The
message that made the turn is still answered once the turn is saved: a
trigger returns once its actor has applied it, whether its sends are
taken or refused (adversarial pass 126).

## Done when

`test/ticket30.ts` runs three runners on one SQLite file. One of them
refuses to save an actor's end to its caller (as a storage refusing it
would) and dies 1.5 s after the first refusal, long after the turn was
saved and answered. Of 24 forwarded calls, every one ends by its 45 s
deadline. The soak of `ticket27.ts` and `ticket27-end.ts` shows no
late call.

## Log

- 2026-12-11: found while hunting the hang seen once in ticket 27's
  test. Before the fix, `ticket27-end.ts` left a call late in 4 of 7
  soak runs, and `ticket30.ts` left 7, 12 and 5 of its 24 calls late
  in three runs on 145e4ee's provider. A first theory, that Effect
  Cluster's notice to a runner just dead stalls a send and holds up
  the sends behind it, was wrong: a bound on each try did not change the
  soak, and the debug log put every stuck send in the killed runner's
  own log. A first fix answered
  `Deliver` only once the turn's sends were handed over, so the message
  was delivered again; it passed `ticket30.ts` and the soak, but a
  trigger then waited for as long as its actor's sends were refused,
  against adversarial pass 126's checks, so it was replaced by waking
  the actors of shards taken over. After: `ticket30.ts` passes.
