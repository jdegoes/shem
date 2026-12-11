---
id: 20
title: "Re-attaching a receipt whose attach was interrupted waits for ever"
state: closed
kind: bug
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-11
decisions: [385, 391, 402, 405]
resolution: fixed
closed_by: d2f38a3
---

## Problem

Reported by the Cloudflare agent for decision 402 and confirmed on
memory: when a caller interrupts an attached receipt, the receipt never
gets an end, so a later `attach` of the same receipt waits for ever.
Cloudflare now matches memory, and its check T15-CF5 expects the wait.
A wait with no end breaks decision 385 (every request gets exactly one
response; no silent waits).

## Expected

Interrupting an attached receipt interrupts the invocation, and the
receipt records that end, so every later `attach` ends interrupted at
once; or, if interrupting an attach only detaches, the invocation runs on
and a later `attach` gets its end. Decide which, record it, and make
every provider do it.

## Done when

A test on memory, SQLite, TestRuntime, Cluster, Cloudflare, Golem and
`Http.provider` interrupts an attach, re-attaches, and gets the decided
end without waiting; T15-CF5 asserts it.

## Log

- 2026-12-10: decided by the documented semantics, not chosen anew: an
  attached call is the invocation's call, and interrupting a call
  interrupts its invocation (`forms.ts`: "Interrupting the Effect
  interrupts the invocation", which every provider's `attach` port
  returns; the guide: "A client that goes away ... interrupts the
  invocation", and on Golem "a re-attached caller that goes away
  interrupts the invocation, as on memory"; Cluster: "interrupting the
  caller interrupts the invocation (re-attached by receipt too, decision
  249)"). So the invocation
  ends interrupted, and its record must keep that end. Root cause: the
  caller's `end` reaches the actor, whose host deletes the invocation and
  answers nothing (`host.ts`, an end from the caller), so the record, the
  only thing a later attach reads, never got an end. Fixed on memory and
  SQLite (`LocalSystem.interrupt` ends the record interrupted after
  delivering the end, unless the actor's own end came first; a call's
  record, which leaked the same way, goes), on Effect Cluster (the
  actor's entity, applying a caller's end of a submitted invocation it
  still serves, sends the record `Interrupt` in the same turn's outbox,
  after anything it sent before), and on Cloudflare (the same, in the
  actor object's turn, written with its snapshot); `ActorHost.callerOf`
  gives a provider the invocation's caller. TestRuntime has no receipts.
  Through `Http.handler` and `Http.provider` it follows from the server's
  provider. Tests, failing before and passing after:
  `code/shem/test/receipt-interrupt.ts` (memory, SQLite across a restart,
  two attachments, over HTTP), `code/shem-cluster/test/ticket20.ts`, and
  `code/shem-cloudflare/test/ticket15-http.mjs`'s T15-CF5, which now
  asserts the interrupted end, twice, at once. Remains: Golem. Its
  router's receipt record is the invocation's inbox, finished by a
  `ShemCall` keeper that awaits a promise the actor completes with its
  end; the router's `interrupt` (on a re-attached caller gone, `check`,
  or the router's `stop`) sends the actor an `end`, which answers nothing,
  so the promise, the keeper and the record never end, and a later attach
  polls for ever. The fix there is the same: in the actor agent's
  `deliver`, before `host.receive` of an `end` from the caller, read
  `host.callerOf(handle)`; after it, if that caller is a `client` (a
  submitted invocation's promise), send it `{ t: "end", handle, exit:
  { _tag: "Interrupt" }, toCaller: true }` through the agent's transport,
  so the promise completes and the keeper hands the end to the record.
- 2026-12-10: fixed on Golem, closing it. The actor agent's `deliver`
  reads `host.callerOf(handle)` before `host.receive` of a caller's
  `end`; if the invocation was still served and its caller is a
  submitted invocation's keeper (a `client` address whose id is marked
  `record`), it sends that caller an interrupted end in the same
  invocation, unless the turn already sent one, so the keeper's promise
  completes, the keeper hands the end to the record (the inbox), and
  every later attach ends interrupted at once. Only a keeper's promise:
  a first version completed every client caller's promise, and
  `router-interrupt` showed that Golem's `complete_promise` on the
  promise of a router request whose caller went away (an ephemeral
  agent whose invocation has ended) never returns, so the actor's agent
  hung (status Running, its oplog stopped at `complete_promise`, every
  later call queued behind it). Test, failing before (attach 1 timed out
  after 30 s) and passing after:
  `code/shem-golem/scripts/http-receipts.mjs`'s
  `router-receipt-reattach-interrupted` (an attach interrupted, the
  invocation interrupted, then two attaches through `Http.provider`,
  each ending interrupted in under 10 s).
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
