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

- 2026-12-11: a second audit of the move found seven problems; all are
  fixed, and the router is decision 409's backstop that fails loudly.
  The router now asks the agent's `ShemMover` (durable, one per agent)
  to move it, and answers 503 with the reason if it cannot: a request is
  never sent to an agent left on an earlier revision. (1) Concurrent
  requests each ran the whole move, and one's stale revert could drop
  another's work: Golem runs a mover's invocations one at a time, and
  the mover checks that the oplog has not grown before it reverts.
  (2) Only `End` closed a `complete_promise`: the history skips regions a
  `Revert` dropped or a `Jump` skipped, and an agent with a `Revert` or
  `Jump` after its stuck call is not reverted. (3) A failed REST step was
  ignored, so an agent a dead router left interrupted got an update it
  never took and then the request: every step is checked, an interrupted
  agent is moved too, and an interrupted one is resumed on failure.
  (4) REST calls had no bound: each has 10 s, the update 40 s; the
  per-request read of another component's revision stays (a router is a
  new agent for each request, and the host API gives no other
  component's revision). (5) An earlier revision's router awaits its
  promise, not its inbox: the new code also hands the end to a
  `ShemSettler`, which completes the promise only while that router is
  running or suspended. The settler is durable, with an ordinary id:
  Golem matches a card's `Type(*)` only to a name ending in its
  arguments, never a phantom's `Type()[uuid]` (golem-common's
  `AgentOwnerLeafPattern`), so a trigger to a phantom reaper was denied.
  (6) The previous entry said an automatic update "loads its snapshot".
  That holds for the stuck path (observed, and `old-agent-hung-recovers`
  checks Golem records it as snapshot-assisted), while an idle agent's
  automatic update was refused its snapshot (observed); its cause, the
  earlier card's missing self-view, is likely but not confirmed in
  Golem's source, and why the two differ is not established. The stuck
  path relies on the new code making the same host calls as the old up
  to that `complete_promise`; the same check tests it. (7) The README
  named a parser of the router's own; it uses `Http.parseRfc3339`.
  `test.sh` now deploys the old revision with 5f4810b's cards (no
  self-view, inbox `finish`, `reap` or `settle`). Tests, failing before
  (against 3b416f8's provider: a racing update failed; an agent left
  interrupted stayed on its revision, failed; an agent with a revert
  after its stuck call answered 200 after that revert was undone; the old
  router's call answered 502 at 60 s) and passing after:
  `old-agent-concurrent-move`, `old-agent-router-gone-mid-move`,
  `old-agent-unmovable-503`, `old-router-end-after-move` in
  `code/shem-golem/scripts/old-agents.mjs`. `test.sh` tries the last
  once more (deploying the old revision again) if the move came after
  the call's end: Golem once held the first request after a deploy
  about 60 s, so the call was not moved mid-call.
