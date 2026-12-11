---
id: 26
title: "Golem: an actor hangs for good answering a router call whose caller went away"
state: closed
kind: bug
area: [provider-golem, http]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-11
decisions: [385, 391]
resolution: fixed
closed_by: fe8884f
---

## Problem

Found while fixing ticket 20. Golem's router sent each request's
invocation with a Golem promise as its reply-to, owned by the router's
own agent, an ephemeral `ShemHttp` phantom. A request whose caller goes
away ends the router's invocation. If the call then ends before the
router's inbox notices the caller gone (within about three seconds), the
actor's agent completes that promise in its `deliver`, and Golem's
`complete_promise` on a promise whose ephemeral owner's invocation has
ended never returns. The actor's agent hangs for good (status Running,
its oplog ending at `START golem::api::complete_promise` with no `END`),
and every later call to the actor waits behind it. Golem's other
providers have no such wait: this broke decision 385 (every request gets
exactly one response).

## Expected

A call whose caller went away may end at any time, and the actor answers
its next call promptly.

## Plan

Never complete a promise whose owner may be gone from inside the actor's
invocation. Options weighed: handing the completion to a fire-and-forget
helper only moves the hang to that helper (an agent stuck for good, and
a leak); cancelling the promise when the router's request is interrupted
cannot run, since a caller that goes away ends the router's invocation
without its finalizers. So no actor completes a router's promise: its
call's end goes, like its elements, to the call's `ShemInbox`, a durable
agent the router already polls, by a fire-and-forget trigger.

## Done when

A test on the real local Golem server makes a router call, leaves it,
lets the call end, then calls the actor again and gets its answer
promptly; it fails before the fix.

## Log

- 2026-12-10: reproduced and fixed. The router's calls (actors' methods
  and `/fn/` functions) now have a reply-to marked `endTo: "inbox"`: an
  end to such a caller is handed to the call's inbox by a trigger
  (`finish`), which is fire and forget, to a durable agent, and arrives
  after the elements (triggers from one sender arrive in order). The
  reply-to still carries a promise, which the router also awaits, for
  actor agents made by an earlier revision: Golem keeps an agent on the
  revision it was made with, and a first version without the promise
  broke them (`ShemTicker("arg:")`, made long ago, failed to answer
  through the router: "Error converting from js 'undefined'", and
  `http-client` hung). Such an old agent still completes the promise, so
  it can still hang this way until it is updated; every agent made by
  this revision cannot. When the end comes from the inbox, the router
  completes its own promise (it is alive then): a Golem promise it
  awaited and never completed held its invocation open, and a second
  version cut each response off (curl exit 18, `http-client` failing
  with "other side closed").
  The inbox's `poll` answers the elements and the end together, and an
  inbox whose call ended with its caller gone is deleted without
  interrupting anything. Each actor agent's permission card lets it
  invoke `finish` on every component's inbox. Promises stay where their
  owner is durable and awaiting: a `ShemCall` waiter, a function's
  worker, a receipt's keeper. Test, failing before (the later call had
  no answer within 30 s; the oplog showed the hang) and passing after:
  `code/shem-golem/scripts/router-checks.mjs`'s
  `router-caller-gone-then-end` (`alarmrun.ring` of 2 s, its request
  aborted at 0.7 s, then a new call answered `"rang"` in under 10 s).
- 2026-12-11: agents made before the fix are fixed too. Golem keeps an
  agent on the revision it was made with, so an actor agent made before
  fe8884f (ticket 26) still completed the router's promise and could hang
  for good, and a submission made before d2f38a3 (ticket 20) had no
  `record: true` on its keeper's address, so re-attaching after an
  interrupted attach still waited for ever. The router now moves an
  actor's agent made by an earlier revision to the current one before
  addressing it, through Golem's REST API (`cleanup`), and waits for the
  update. An agent not running is updated by snapshot (`manual`): an
  automatic update could not load its snapshot (its card, from the
  earlier `golem.yaml`, had no self-view, which `Snapshot.ref`'s
  restoration needs; the effect-golem README says so), and then replayed
  the whole history, which diverged on the new code. A running agent is
  interrupted; one stuck in `complete_promise` is reverted to just before
  that call (it never returned, so only its start is dropped), interrupted
  again, updated automatically (which loads its snapshot) and resumed, so
  the invocation goes on from there on the new code and sends its end to
  the inbox. The new code reads an earlier revision's caller addresses as
  theirs: an inbox `http-` with no `endTo` is a router's (its end goes to
  the inbox), an `rc-` with no `record` a record's keeper. Every actor
  card now grants self-view, so a new agent's snapshot loads. Test,
  failing before (all four: the hung agent answered 502, the idle one hung
  after a call left by its caller, attach 1 timed out after 30 s, the
  other component's agent stayed on its revision) and passing after:
  `code/shem-golem/scripts/old-agents.mjs`, run by `test.sh` after it
  deploys the provider from 5f4810b (`scripts/old-revision/`, with its
  cards) and makes agents on it (`old-agent-hung-recovers`,
  `old-agent-caller-gone-then-end`, `old-receipt-reattach-interrupted`,
  `old-agent-other-component`).
