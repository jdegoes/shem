---
id: 306
title: "Cluster: the close runs once its entities' registration scope has closed, so a defect then waits the whole termination timeout"
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-31
decisions: [481, 819, 866, 1048]
resolution: done
closed_by: null
---

## Problem

Shem's Cluster provider (`code/shem-cluster/src/shem-cluster.ts`)
registers its entity types, `ShemCall` among them, with
`sharding.registerEntity` in the provider's own scope. It then adds its
close finalizer to that scope, after them. Finalizers run last first, so
the close runs first, at the scope's close. By then the scope is
already closed, and that scope is each entity manager's `managerScope`.

Effect Cluster 4.1.2 forks a defect's restart into `managerScope`
(`internal/entityManager.js:302-309`). So when an entity dies of a
defect while Shem's close runs, the entity is still active:

- the rebuild is accepted, which leaves the entity's ref pending;
- the forked restart never runs;
- nothing opens `endLatch`.

The entity's drain then waits the whole `entityTerminationTimeout`
(5 s). This is the second case in John's Effect Cluster finding:
`/Users/john/Documents/effect-cluster-findings-2026-12-28/entity-restart-close/FINDING.md`,
with `repro-closing.mjs`.

Evidence:

- ticket 118 F2's `f2fix-check2`, CB3: the Open turn killed from a hook
  inside the provider's close. The drain waited exactly 5 s, and no
  "Defect in entity" was logged.
- An instrumented copy of `entityManager.js` printed `Defect
  active=true`, `rebuild accepted` and `managerScope Closed`, and
  nothing more from the restart.

Today the close's bound has three terms (decision 819, F2): the
deadline, one SQLite statement in flight, and
`entityTerminationTimeout`. That third term is what covers this case.

## Plan

1. Order Shem's close so that it runs while the scope its entities are
   registered in is still open. For example, register the entities in
   a scope that closes after the provider's close, or add the close's
   finalizer before the registrations.
2. Show whether that removes the wait:
   - in `repro-closing.mjs`, with the same reordering (the finalizer
     added before the registration, or in an outer scope);
   - in CB3, with the turn killed inside the provider's close again.
3. If it does, drop the third term from the bound: in the guide,
   on the website, in CB1 to CB3's limits, and in a new decision that
   supersedes 819's bound. Keep a check, with its mutant, that a defect
   during the close is restarted or ended without the wait.
4. If it does not, record why, and the third term stays.

Not part of ticket 118 F2, which lands with the three-term bound.

## Log

- 2026-12-28: filed (the coordinator, after `f2fix-check2`).
- 2026-12-31 (decision 1048, provisional): the reordering does not
  remove the wait, so the third term stays (the Plan's step 4).
  `repro-closing-order.mjs`, beside the finding, is `repro-closing.mjs`
  with the registration in a scope of its own, forked from the layer's
  scope before the close's finalizer is added (`ORDER=fork`), so the
  close runs while the managers' scope is still open; `ORDER=before` is
  the original order, and `CLOSE_MS` the close's own length. Measured
  with effect 4.1.2 (`code/shem-cluster`'s), a 3 s termination timeout,
  the handler dying 6 ms into the close:

  | order | the close's own length | the close took | restarts logged |
  | --- | --- | --- | --- |
  | original | 100 ms | 3112 ms | 0 |
  | original | 1000 ms | 4013 ms | 0 |
  | forked | 100 ms | 3113 ms | 1 |
  | forked | 400 ms | 3413 ms | 1 |
  | forked | 700 ms | 716 ms | 2 |
  | forked | 1000 ms | 1014 ms | 2 |

  Forked, the defect's restart is forked into an open scope and runs,
  but it first sleeps its delay (500 ms by the default policy). When
  the close ends inside that delay, the managers' close interrupts the
  restart, and the drain waits the whole timeout: the finding's first
  case in place of its second. Only a close that outlasts the delay
  avoids the wait, and Shem's close is usually far shorter. So the
  reordering would trade one case of the third term for the other, and
  it would let a restarted entity run turns during Shem's close, past
  its deadline. Shem's code is left as it is; the close's bound keeps
  its three terms (decision 819), and CB3 keeps checking them.
