---
id: 600
title: "Cluster: RAE2's call e21 heard its run's six elements but never its end, under load, with the storage not saturated"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-02
decisions: []
resolution: "Fixed by ticket 552: the failing tree predated it"
closed_by: agent-459
---

## Problem

In ticket 509's Cluster `npm test` (agent-459, tree c5506bb3a, the
Cluster lock taken 22:20 on 2027-01-01, a load average of about 30 to
50), `test/run-after-end-keyed.ts` failed RAE2's liveness half. Its
safety half passed. No ticket held it. 509 changes only the HTTP
port's headers (`listen`), which RAE2 does not use.

- Call e21 (`Fn.client(Stream)`) heard all six elements of run
  `r2:657a327e`, then nothing. It ended gated, "not done within its
  gate, 129510 ms", past its 65 s deadline.
- The DEADLINE report shows the call's `Open` message unprocessed on
  shard `default:288`, held by `localhost:30500`, and the function's
  `Run` unprocessed on shard `default:103`, held by `localhost:30502`
  (r2). The call record `~call/...` has `count` 6, and `~fnrun/` is 2.
  r1 (`localhost:30501`) was unhealthy, killed after saving another
  call's end, as the check means it to be.
- The storage probe: ρ 0.30, E 231 ms a commit, Q 198 ms. The file was
  not saturated, so this is a liveness miss, not a slow disk.

The file passed alone on the same tree afterwards
(`/Users/john/.tmp/agent-459/t509/alone/run-after-end-keyed.log`).

Kept in `code/shem-cluster/evidence/ticket-600/`:
`run-after-end-keyed.log.gz` (the failure's output, with the DEADLINE
report) and `suite-cluster-test.log.gz` (the suite's log).

## Unverified

- Whether the Run redelivered to r2, a second run of the call (`~fnrun/`
  2), was waiting on the end of the first run's record, or was never
  read. Nothing in the kept output says which.
- Whether it comes from load alone. The probe says the disk was not
  the cause.

## To do

- Read why the redelivered `Run` on r2 stayed unprocessed while the
  caller waited for an end, and fix it, or show it is the check's.

## Resolution

Ticket 552's case, on a tree without 552's fix. Ticket 509's suite
ran on c5506bb3a, and 4abb3e9e7 (ticket 552, landed 2027-01-01 21:43)
is not its ancestor. The kept output has no "# cut at a run again the
app held" line, which RAE2 prints since 552.

The order, from the kept output:

1. r1 ran e21's first run and died (killed after saving another call's
   end) before e21's caller heard any of it: the call record's `seen`
   holds only `#r2#` ids.
2. The `Run` was delivered again to r2. Its run, `r2:657a327e`, was
   run 2 (`~fnrun/` 2), recorded as a run again (`again` 1).
3. e21's caller heard its six elements, each once and in order.
4. The app held the run after its elements: it is `holding` in the
   runs line. It ended nothing, so the caller heard no end.

So the end was never sent: the check's app holds it (ticket 31's way of
seeing a run again not stopped), and the code is right. On main,
`heldAgain` (`test/held-again.ts`) cuts exactly this: given e21's heard
elements and its run's row from the kept output, it returns
`r2:657a327e`. RAE2's call is then judged `interrupted`, as HA1
(`test/run-again-unheard.ts`) latches by order.

## Log

- 2027-01-01: filed by agent-459, from ticket 509's Cluster suite: a
  failure no ticket held.
- 2027-01-02: closed by agent-459 as fixed by ticket 552: the failing
  tree predated 552, and the kept e21 is its case, which `heldAgain`
  cuts on main. Nine runs of RAE2 on main (87b6a50b1) passed.
