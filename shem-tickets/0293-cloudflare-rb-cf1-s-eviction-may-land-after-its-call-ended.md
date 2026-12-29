---
id: 293
title: "Cloudflare: RB-CF1 reconnected 4 s in under load; its eviction may land after its call has ended"
state: closed
kind: test
area: [provider-cloudflare, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-28
updated: 2026-12-28
decisions: [875]
resolution: fixed
closed_by: decision 875
---

## Problem

Moved from ticket 143 (its scope split, the coordinator's ruling on
2026-12-28). shem-cloudflare's `test/reconnect-bounds.mjs`, in a full
`npm test` on ticket 126's merged branch beside core's `npm test`
(2026-12-25), failed RB-CF1: "it reconnected after 4164 ms, not past the
minute". Its caller heard the call's end about 4 s in, though every
reconnect was to be refused for 75 s
(`/Users/john/.tmp/t126-logs/m-cf-test-2.log`, kept in
`/Users/john/.shem-test-failures/test-2026-12-25T05-36-15-656Z-xt54Li`).
The file then passed alone on `origin/main` (0fb02c8b) and on the
branch, run at once (`base2-rb-1.log`, `m-rb-1.log`). The check drives
a function call, which ticket 126 does not dedupe.

Hypothesis (unverified): the eviction the check posts 300 ms in landed
after the call had already ended (an 800 ms call, its object slow to
start under load), so no reconnect was needed. That would make the
check's precondition a race, not a product defect.

## Expected

RB-CF1 decides by state: the eviction lands while the call is still
running, by construction (the call held open until the eviction is
seen, for example), not by a 300 ms lead on an 800 ms call.

## Plan

Confirm the hypothesis from the Worker's own record of the call's end
and the eviction (a probe, not a widened bound). Then hold the call
open on a gate the check opens after the eviction, and assert the
order.

## Done when

RB-CF1 holds its call open across the eviction by construction, a
mutant or a hand break that skips the reconnect refusal is still
caught, and Cloudflare's `npm test` passes.

## Measured

A probe on 2026-12-28, run in the suite lock on main `084afdd00`
(`/Users/john/.tmp/agent-a823-logs/t293/p293c.out`), had the Worker
record each run's start and end and each eviction:

- P1, RB-CF1 as it was (an 800 ms call, evicted once its run started):
  the run started 390 ms after the call was sent and was evicted at
  397 ms; that run never ended, the run after the eviction did, and the
  caller reconnected past the minute (76.8 s).
- P2, the same with a 100 ms call: started at 395 ms, evicted at
  399 ms, the same outcome.

So the eviction lands 4 to 7 ms after the run starts. The check was
right only while the run outlasted that gap, which load can close: an
800 ms call whose object was slow to start, evicted by a lead fixed at
300 ms, could end first (the hypothesis), and the probe shows nothing
but that gap stands between them.

## Fixed (decision 875)

`test/reconnect-bounds.mjs` evicts each call while it runs, by
construction. `cutOff` waits until the call's run is recorded started
(its object known), with no deadline of its own (the runner's hang
guard ends a call that never starts), then refuses its reconnects and
posts the eviction. RB-CF1's and RB-CF2's calls are held on a gate
(`millis` 0) that the check opens only after the eviction is posted, so
no call can end before its eviction. RB-CF3's four-minute call needs no
gate; its bound now counts from when its eviction was posted
(`took >= evictedIn + 100_000`), not from a fixed 300 ms. `/evictfn`
answers "no object" when the call's object is not yet known, rather
than evicting nothing.

Mutants (`test/reconnect-bounds-mutants.mjs`, in `npm test`), each
judged by RB-CF1 alone (`SHEM_RB_ONLY`): `refusal-dropped` (the check
never refuses the reconnects) and `ended-before-eviction` (the gate
opened and the run ended before the eviction, the order the probe found
load could produce), each caught by "not past the minute", their exact
sets recorded in the landing's own lock.

## Log

- 2026-12-28 (agent-a823b6689371f217e): probed in the lock (see
  Measured): the eviction lands 4 to 7 ms after the run starts, in both
  an 800 ms and a 100 ms call. The coordinator ruled that measurement
  enough to justify the gate. Fixed as decision 875, with two mutants
  whose exact sets the landing records in its own lock and judges on a
  rerun.
