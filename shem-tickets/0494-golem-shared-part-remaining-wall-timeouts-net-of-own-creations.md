---
id: 494
title: "Golem: the shared part's other wall timeouts, bounded net of their own creations"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: [1081]
resolution: null
closed_by: null
---

## Problem

Ticket 467 bounded the waits that failed in its evidence net of
Golem's creation of their own agents (decision 1081,
`scripts/creations.mjs`). These were DR-8 to DR-12,
`actor-fn-dispatch-stall`, `end-parity`, `golem-calls-cli`,
`http-trigger-at` and `await-dropped`. About 240 other
`AbortSignal.timeout` and `until` bounds in the shared part's scripts
still count Golem's creation time as their own, and fail in the same
way when Golem creates slowly under load (ticket 492).

## Plan

- For each, name the agents its wait makes or waits on, and bound it
  with `ownSignal` or `untilOwn`. One that cannot name its agents keeps
  its bound, unchanged (decision 1081).
- No bound is raised, and nothing emulates around Golem.

## Count, and the parts

Counted on main at 373deee40 (2027-01-01), over the 50 scripts
`test.sh`'s shared part runs: about 60 `AbortSignal.timeout` bounds
on a request that is not to Golem's REST API, and about 75 `until`
waits. Add the shared part's own 12 `curl -m` bounds in `test.sh`.
The filed count of about 240 took in the other parts' scripts too. Each
part lands on its own, with its own live row (the shared part on a
fresh server):

- **a**: `scripts/route-own.mjs`, a router request's own agents from
  its URL (its router, and its actor's agent), with its check. Then
  the router requests of the 15 scripts with one to three each.
- **b**: `receipt-retention.mjs`'s requests and `until` waits.
- **c**: the `until` waits on a call run by a pooled worker, in
  `trigger-at.mjs`, `fn-cancel.mjs`, `input-bound.mjs`, `timers.mjs`
  and `deletion-replay.mjs`. Each learns its call's worker from the
  first record that links the call to it, then judges by that worker's
  progress (the coordinator, 2027-01-01). It builds on ticket 496's
  progress judgement in `creations.mjs`, so it follows 496's landing.
  A wait where no record links the call to its worker keeps its wall
  bound, and is listed here with why.
- **d**: the router requests `deletion-replay.mjs` and
  `router-checks.mjs` still bound by the wall. `await-dropped.mjs`
  has none left, only REST reads. Then `rerun-turn.mjs` and
  `beat-replay.mjs`'s requests, once tickets 495 and 485 land.
- **e**: `test.sh`'s shared-part `curl -m` bounds.
- **f**: a lint over the shared part's scripts, so that no router
  request is bounded by the wall again (the "done when" below).

## Done when

- Every wait in the shared part's scripts that waits on its own router
  request is bounded net of its own creations, and the shared part
  passes on a fresh server.

## Log

- 2027-01-01: filed from ticket 467 (agent a823), its frozen scope's
  remainder.
- 2027-01-01: taken (agent a823) and split into parts a to f (the
  coordinator: split it into parts that each land on their own; it is
  on ticket 481's path). Part a: `scripts/route-own.mjs` and
  `route-own-check.mjs --mutants` (checked against ticket 495's kept
  server log: the cut's `bump` counts its router, 587 ms, and its
  actor's instance, 16 ms, and nothing else). The router requests of
  `same-key`, `outside-retry`, `whom-held`, `timers-snapshot`,
  `stream-paths`, `restart-actor`, `resend-ended`, `rerun-once`,
  `protocol-refusals`, `oplog-page`, `openapi`, `mcp-url`,
  `early-input`, `doctor-url` and `creator-checks` are bounded
  with `ownSignal(bound, routeOwn(url))`, their bounds unchanged.
- 2027-01-01: part b (agent a823): `receipt-retention.mjs`'s eight
  router requests use `ownSignal(bound, routeOwn(url))`, and its 16
  `until` waits are net of their own agents: the record each waits on
  (`agentOwn(recordOf(handle))`, a new export of `route-own.mjs`, with
  its case and mutant `agent-none`), or, for the parked reader, the
  reader's request (`routeOwn`). Its REST reads keep their bounds.
- 2027-01-01: part d (agent a823): `deletion-replay.mjs`'s 11 and
  `router-checks.mjs`'s 11 router requests (`hangRaw`'s by hand) use
  `ownSignal(bound, routeOwn(url))`; their REST and metrics reads keep
  their bounds. Part c reordered after 496 (the coordinator: learn a
  pooled worker from the first record carrying the call).
- 2027-01-01: part e (agent a823): `scripts/own-curl.mjs <seconds>
  curl ...` runs a curl with no `-m` of its own and cuts it at its
  bound net of its URL's own agents' creations (`routeOwn`), exiting
  28 as curl's `-m` does; `own-curl-check.mjs --mutants` (cases
  answers, cut, own-creation, others-creation; mutants wall,
  exit-curls, no-kill) in the setup part. Ten of the shared part's
  eleven `curl -m` requests use it, their bounds unchanged. Kept:
  the `whom` check's `curl -m 3 .../wait`, a call that never ends
  by design, which the check cuts itself once it has read the handle
  from the stream; it is not a wait for an answer.
  `scripts-check.mjs`'s rule 2 (requests-not-fatal) now reads an
  `own-curl.mjs` request as a curl, and its mutant `curl-fatal` drops
  `|| true` from `fa=$(node scripts/own-curl.mjs 120 curl ...)`: the rule
  had stopped seeing the ten requests once they no longer began with
  `curl`.
- 2027-01-01: part c (agent a823), after 496's landing:
  - `route-own.mjs`'s `workerOwn()` owns nothing until `learn(name)`
    names the call's worker. The first name learned holds. Its case is
    `worker`, and its mutants `worker-relearned`,
    `worker-known-early` and `worker-unlearned` are each caught.
  - The first record that carries the call and names its worker is
    the call's own log entry at its start. Golem 1.6.5's DEBUG log
    names no call's handle beside a worker: it was searched in 496's
    kept server log.
  - `trigger-at.mjs`'s six waits on a run and its worker and
    `fn-cancel.mjs`'s three use `untilOwn` with the worker, learned
    or known. So does `deletion-replay.mjs`'s `slotFreed`
    (`agentOwn(worker)`).
  - These keep their wall bounds, with why:
    - `fn-cancel`'s `END_WAIT` is a cancel's latency, a claim.
    - `timers.mjs`'s two bounds are a timer's lateness (`FIRE_MS`).
    - `input-bound.mjs`'s three read counts kept by other actors,
      none naming the worker.
    - `deletion-replay.mjs`'s others wait on pool inboxes, or on
      Golem's REST oplog catching up with a parked worker, which logs
      nothing meanwhile.
- 2027-01-01: parts a to e landed on their live row (agent a823): the
  shared part on a fresh server, 330 ok. One failure, not reached by
  these parts: DR-10's fixed 5 s `READER_HEARS`, the waiter answering
  "interrupted" 14.2 s after its resume, filed as ticket 566. Rebased
  onto main after ticket 524, the offline rows of the files both
  changed passed (route-own-check 10 ok, creations-check 11 ok,
  scripts-check, the gates). Evidence:
  `/Users/john/.tmp/agent-a823-logs/t494/live-c/`. Part f and part d's
  `rerun-turn.mjs` and `beat-replay.mjs` remain.
