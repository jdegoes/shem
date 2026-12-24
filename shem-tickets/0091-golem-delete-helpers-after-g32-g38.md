---
id: 91
title: "Golem: delete helper agents once Golem fixes G32 and G38"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-21
decisions: [503, 541]
resolution: null
closed_by: null
---

## Problem

A TODO for Golem bugs (decision 503). On Golem 1.6.4 a call that arrives
while an agent is being deleted aborts the server (G32), and an RPC retry of
an awaited call to an agent that deleted itself re-creates it (G38). So Shem
does not delete its per-call helper agents on Golem. Each call leaves its
worker (`ShemFunction`), input agent (`ShemFunctionInput`) and inbox
(`ShemInbox`); a submitted invocation leaves its record; an earlier
revision's router leaves a `ShemSettler`; a kept call leaves a
`ShemWaker`. Shem's Golem provider also leaves one mover agent
(`ShemMover`) per ask to move an agent a deploy left behind. Removed with
the other helpers once Golem fixes G32 and G38.

An actor cannot delete a helper itself (G46: no host call deletes an agent),
so with deletion switched on each helper deletes itself at its closing gate.

**Routers.** With `deleteHelpers` off, Shem no longer deletes a request's
router agent (`ShemHttp`, `ShemOtherHttp`) at the request's end: the reaper's
`reap([router])` is behind the switch too, because an interrupt landing during
that deletion could abort the server (G32). Golem keeps a record of every
ephemeral agent, so **one router record is left per HTTP request**: the
leftovers grow with every request, not per revision or per caller. Interrupts
sent to routers are unchanged. When this ticket switches deletion on, the
routers are deleted again with the rest.

How the other leftovers grow:

- per request: the router (above), and a router call's inbox (`http-<uuid>`);
- per outside call: the waiter (`ShemCall`, ephemeral) and its `ext-` inbox;
- per function call: the worker and its input agent;
- per submitted invocation: the record;
- per timer or deadline: the wakers;
- per move: the mover; per completed promise: the settler.

**Listing cost.** The leftovers slow down everything that lists a
component's agents, a user's deploy included. Golem's listing
(`workers/find`) costs about 12 to 17 ms per agent on the server, whatever
`precise` or `count` is, and a filter saves nothing (G54, measured on 1.6.4:
a whole walk of 4000 idle agents takes 70 s, its last page 23 s). A full
Golem suite run leaves about 3840 agents, and its deploys' listings hit
their 30 s bound per request (`deploy-loads`, `deploys`, `held-wake`
timed out at a high load, 2026-12-17). Which helper agent types Shem still
needs is under a separate audit.

Timed function workers (`ShemFunction("ft-<timer id>")`, ticket 32,
decision 504) are never deleted: Golem's scheduler may bring their `run`
twice, and a timer's cancel is awaited. They become deletable once G32,
G38 and G55 are fixed; until then each function timer leaves one agent.

**Retired pooled workers (ticket 32).** A pooled function worker
(`ShemFunction("w-3-<j>-<i>")`) is retired after `WORKER_RETIRE` (1000)
runs: its slot moves to a worker of a fresh name (`w-3-<j>-<i>-r<k>`) in
the turn that frees it, and its claim agent deletes the retired one once
Golem says it is idle, behind `deleteHelpers` like every helper. With
deletion off the retired worker is left, so until Golem's fix **a pooled
worker's storage grows by about 3.3 KB per call** for good (G33: Golem
keeps every oplog entry of a live agent, none trimmed behind snapshots;
measured after 1000 calls on 1.6.5: 142 compressed chunks of 1024 entries,
3.3 MB, the first still kept after 33,388 snapshots). Deletion on bounds
one worker to about 3.3 MB and a pool of 64 to about 210 MB. The checks
`pool-worker-retired-storage` and `pool-worker-retire-race` wait on this
ticket.

## Done when

- A Golem release with G32 and G38 fixed is the one Shem targets.
- Helper deletion (`host({ deleteHelpers: true })`) is the default.
- The checks that print `skip - <check>: waits on Golem G32 and G38 (ticket
  91, decision 503)` run and pass, and the whole Golem suite passes with
  deletion on, on the fixed Golem.
