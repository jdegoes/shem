---
id: 146
title: "Golem: an actor's call of a function has no mid-call bound"
state: closed
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-31
decisions: [776, 958]
resolution: fixed
closed_by: decision 958
---

## Problem

An actor's call of a function (reply-to kind `actor`, answered by wire
through `deliverText`) has no inbox, so decision 776's mid-call bound
never arms for it. A worker frozen in that call leaves the actor's
invocation waiting for ever. Found by ticket 144's agent from
`src/shem-golem.ts`; not checked live.

## Expected

The bound holds for an actor's call of a function as for any other
caller's (decision 391): a worker silent for `MID_CALL_BOUND` is taken
for lost, and the actor hears `Unavailable` (`Unconfirmed`).

## Plan

The worker's claim slot holds the signs of life (its begin, and a beat
every `WORKER_BEAT`, 5 s, while the run goes on), and the claim agent's watch ends
a silent call by name (the coordinator's approval, 2026-12-27).

## Done when

- `mid-call.mjs` MC-12 freezes the worker of an actor's call and
  requires the end at the bound, with the live mutant
  `actor-fn-unwatched` caught; MC-13 keeps an 80 s live call, with
  `worker-beat-dropped` caught.
- The Golem README, the guide and the website's Golem page say it.

## Log

- 2026-12-27: confirmed live from the source on main (8a0184bf): a run
  whose reply-to is an actor has no writer's watch or lease reads, and
  the claim agent's watch ended a begun call only when Golem no longer
  had its worker. Fixed by decision 958.
- 2026-12-28: the beat redesigned (the coordinator: O(1) small entries
  a beat, nothing with no call in flight, no end-of-run tail, `{i, gen}`
  only). The run's end clears the beater's timer, one `Cancelled` a
  run, proven by `beat-replay.mjs` BR-1 to BR-4 (G69's record). Every
  run loop now makes its clients once. Run bc12, per 5 s: a touching
  router's worker 2.8 MB to 0.8 MB, a worker-called one 589 KB to
  376 KB; a beat 21.7 KB in the claim agent, about 19 KB of it Golem's
  own invocation records. The loops' 250 ms steps, what is left, are a
  follow-up ticket.
- 2026-12-28: the offline gates found two holes in the clients-once
  change, fixed: cards-calls could not follow a client kept once made
  (`c ??= yield* client`), and the nested-refusal gate did not read
  one (its awaited `inRead` and `lease`). Both now follow kept clients,
  with mutants `kept-client-call`, `kept-client-escapes` and
  `kept-client-name`. 146's mid-call checks are now MC-12 and MC-13:
  ticket 163 gave main its own MC-11.
- 2026-12-29: br15's BR-3 failed on its premise: a pooled worker's
  per-invocation snapshot (decision 698) means a later invocation's
  resume replays from index 501 and skips 2 to 499, the earlier
  `Cancelled` (483) among them. The coordinator's ruling (a): BR-3
  requires that skip, then both answers. The full-replay fallback on a
  diverged snapshot (G28, G48) is documented as untested.
- 2026-12-29: fn-cancel-resident lost a property in the rework: that
  the worker is let go. It now also requires that, once the cancel has
  ended the run, the worker is no longer Running within suspend_after
  (10 s) plus the slack of watching it. Live mutant
  `beat-after-cancel` (the beater never told the run is over).
- 2026-12-30: beat-after-cancel was caught, but not by the leg it exists
  for: fn-cancel-prompt failed first, and fn-cancel-resident said "no
  control measured" (aaa7914's live runs, the coordinator). Resident now
  judges by its own bounds and needs no control from fn-cancel-prompt.
  Run once unlocked (`/Users/john/.tmp/t127/bac-record.log`), its leg
  caught the mutant in its own words: "was not let go: still Running
  10475 ms after the cancel ended its run, past 10261 ms". Recorded sets:
  beat-after-cancel and cancel-unawaited each fail exactly fn-cancel-early,
  fn-cancel-prompt and fn-cancel-resident.
- 2026-12-30: f146l, the first full run, held on two core `npm test`
  failures that 146 could not have caused (tickets 389 and 147), before
  Golem ran. Ruling (a): its next run accepts exactly those two by their
  words while their tickets are open (decision 959, provisional).
- 2026-12-31: both tickets closed before 146 landed (389 by ticket 304,
  147 by decision 1036), so decision 959's exceptions lapse unused: the
  rebased tree's core runs must pass outright. In land146-checks,
  mid-call's MC-8 failed: its turn, sized for 158 s from a spin's
  rounds timed at load (475 ms each, load 30), ended about 107 s in,
  so the attach at 71 s heard the real end (200, 333 rounds). That is
  ticket 405's item 2, not 146's change; main's run of mid-call passed
  it (mc-main). history.mjs's five checks passed on a numeric run
  (land146-hist).
- 2026-12-31: f146p, the full run on main 500d28767, held on Golem's
  parts shared, throughput, latency, pool and long-turn. One failure is
  146's own harness. BR-3 `later` said "HARNESS:
  ShemFunction("w-3-3-0-r1") is not a pooled worker's name":
  `beat-replay.mjs`, which 146 adds, read the worker's claim agent with
  a pattern that has no slot retirement (`-r<r>`). It now reads it with
  `pool-slots.mjs`'s `slotOf`, which does. The other four are reported
  to the coordinator from the run's kept server logs
  (`/Users/john/.tmp/t127/f146p-evidence/`), for a ruling before any
  rerun.
