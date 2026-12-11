---
id: 27
title: "Cluster: a stream rerun after a runner dies may splice two runs"
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: [391]
resolution: fixed
closed_by: 1ecfa0f
---

## Problem

Unverified, from reading `code/shem-cluster/src/shem-cluster.ts`: when
the runner running a streaming function call dies and the call is run
again on another runner, the rerun answers under the same ids and its
elements are skipped by position, counting what the first run already
delivered. If the function does not give the same elements every time
(an LLM stream, say), the caller gets the first run's elements followed
by the rerun's later ones: two runs spliced into one answer, with
nothing to tell it so. Cloudflare had the same bug and now gives its
caller exactly one run's elements, or interruption when it cannot.

## Expected

A caller gets exactly the elements of one run, each once, then that
run's end; or, when the run it was hearing is lost and another has
begun, interruption, the call going on. The same on every provider.

## Plan

First write a test that kills a runner mid-stream, with a function
whose elements differ between runs, and see what the caller gets. If it
splices, number each run and its elements, and have the caller's side
pass on one run only, as Cloudflare does (decision 408's follow-up).

## Done when

A test on a real cluster shows the caller never gets two runs' elements
in one answer, failing before the fix and passing after.

## Log

- 2026-12-11: opened from the Cloudflare agent's reading of Cluster's
  code while fixing the same bug on Cloudflare (a second audit's F8).
- 2026-12-11: verified and fixed (1ecfa0f). `test/ticket27.ts` runs
  three runners (two child processes) on one SQLite file, starts 8
  `Fn.client` calls and 8 calls of an actor method that forwards the
  function's stream, and SIGKILLs the child runner running the most
  once each has an element. Before the fix every forwarded call cut off
  spliced, for example `r1:2bbafa85:1 r0:a0b2f692:2 ... :6` then
  `result r0:a0b2f692`. Now each run is numbered and its answers carry
  `#r<run>#<n>` ids, so the storage keeps runs apart; the receiver
  passes the first run it hears, drops a lost run's late answers, and
  hears interruption once when a later run begins after it had an
  element (the call goes on, unheard). After: the cut calls hear
  `r1:...:1` then interruption; the rest one run each. Effect code's
  own `Fn.client` calls run in the caller's process, so a runner's end
  does not rerun them; an actor's own stream comes from its saved turns,
  sent again under the same ids, so it does not differ by run.
- 2026-12-11: a second audit found the fix incomplete: the count of a
  call's runs (`~fnrun/`) was removed as the run's end was made, before
  the end was handed to the message storage. A runner dying between the
  two left the run again numbered `r1` once more, under the first run's
  ids: the storage dropped its elements, and its end passed as the end
  of the run the receiver was hearing, so the caller heard the first
  run's elements and the second run's result. `test/ticket27-end.ts`
  kills a runner (`SIGKILL`, from inside `node:sqlite`) as it is about
  to persist a run's end; before the fix it failed in each of 5 runs,
  with 1 to 5 of its 24 forwarded calls ending, for example,
  `r1:...:1-6` then `result r2:...`. Run numbers now come from one
  sequence in the store (`~fnruns`), taken in one SQLite statement and
  never reset, so a run again is numbered past every earlier run of its
  call, also after the call ended or its caller interrupted it. After:
  the calls cut off at their end hear their run's six elements, then
  interruption (6 runs passed, and `ticket27.ts` twice).
- 2026-12-11: the call seen late once in this ticket's test (a
  forwarded call that never ended) was ticket 30: an actor answered a
  message before its sends were handed over, and its runner died in
  between. A per-call deadline now prints a late call's state
  (`test/ticket27-diagnose.ts`). Hunting it also found ticket 31, a
  run mark written before the turn it marks.
