---
id: 279
title: "Golem: an actor's ~tick chain carries an invocation context that grows 3.5 KB a hop, and goes on after its run"
state: closed
kind: bug
area: [provider-golem]
assignee: agent-a823b6689371f217e
created: 2026-12-27
updated: 2026-12-28
decisions: [832]
resolution: fixed
closed_by: decision 832
---

## Problem

A waker (`ShemWaker.wake`, `src/shem-golem.ts`) sleeps and then
triggers its actor's `deliver` with a `~tick` wire. The actor's tick
then arms the waker again. Each trigger's `invocationContext` holds
the spans of every earlier hop, marked `inherited`, so the invocation
grows with each hop, while the wire itself (`{"t":"~tick","at":...,"p":12}`)
stays the same size.

Evidence: IB-G1 run alone on 2026-12-27, with every oplog kept in
`/Users/john/.tmp/agent-a823-logs/t111/ibg1-measure/`. The actor is
`ShemIbecho`, `o2.json`. Its `~tick` deliveries came every 8.0 s and
grew by about 3.5 KB each:

- 43,831 bytes at 18:50:11.6 UTC;
- 123,756 bytes at 18:53:30.2, when the oplog was captured.

That is 24 deliveries over 3 minutes 20 seconds after IB-G1's response
had ended (18:50:09.4), so the chain went on with nothing left to do.
`oplog-grow.py` and `oplog-tickdiff.py` in the same folder read it.

Unverified:

- whether the chain ends;
- why the actor keeps arming its waker after its call ended;
- whether the context's growth is Golem's (an inherited context with no
  bound) or Shem's (a trigger that could start a fresh context).

## Expected

An actor arms its waker only while it has something to wake for. Each
hop's invocation is bounded and does not grow with the chain's length.

## Plan

1. Find what the actor's tick waits on after IB-G1's call ended, from
   its oplog and state, and whether the chain ends.
2. Find whether a trigger can start a fresh invocation context (Golem's
   API). If the growth is Golem's, write a repro in
   `~/Documents/golem-bug-reports-2026-12-16` for John, and record it
   here. Don't work around it.
3. Add a check that a chain of N ticks keeps its invocation's size
   bounded, and that an idle actor's waker stops.

## Done when

- The cause of each part (the chain going on, the context growing) is
  named with its evidence.
- Shem's part is fixed with a check, and Golem's is reported with a
  repro.

## Log

- 2026-12-27: settled from r1, a locked IB-G1 run alone on 436aaf66
  with every oplog kept (`/Users/john/.tmp/agent-a823-logs/t279/r1/`),
  and the code. Three findings:
  - **The chain ends; nothing ran on after a call.** The response had
    not ended at 18:50:09.4. That time was IB-G1's last progress
    line, printed when the echo count changed. `ibecho.pour` never
    answers, so the call was still running. IB-G1 waited for the body
    to end, and only Golem's 300 s HTTP exchange limit
    (`exchange_timeout`, README) ended it, with no end line. In r1 the
    request began at 01:54:31 UTC and was cut at about 01:59:31. The
    router was Running (status 0) at 01:59:28 and Interrupted (3) at
    01:59:36. At that look the actor's watch found its reader ended
    and ended the call. At the next look it let the inbox go. At
    01:59:45 the actor served no call, watched no reader and had no
    timer. The first capture fits too: the router was still Running at
    18:53:05, about 4 min 40 s into its request.
  - **Why the actor re-armed: its call was running.** The `~tick`
    chain is the reader watch of a running call at its 8 s cap
    (`WATCH_CAP`), as designed. It ended exactly when the router was
    seen ended. A watch that ends only on Golem's status is bounded
    here, because Golem stops a router whose caller is gone with no
    finalizer (README, "A router Golem stops with no finalizer";
    `deploy-disconnect-prompt`). The router can send nothing then, so
    its status is the one word left. The lease is the second exact
    end: fenced or stale once the router stops polling. So the watch
    needs no end condition of its own.
  - **The context's growth is Golem's.** Each trigger hop inherits
    every earlier hop's spans: +3,475 bytes a hop in IB-G1's actor
    (43,831 to 123,756 bytes). Repro without Shem: G75,
    `~/Documents/golem-bug-reports-2026-12-16/G75-invocation-context-grows-per-hop.md`.
    Its trigger chain grows 1,635 bytes and 3 inherited spans a hop.
    The same chain made with `schedule-invocation` stays flat at 892
    bytes. It is with John; TODO ticket 282. No workaround: a
    scheduled hop would be emulation, and slower (about 2 s a hop,
    against the waker's paced wakes).
- 2026-12-27: Shem's fault was IB-G1. It took a body cut by Golem for
  the end of the call, and so waited 300 s each run. It now reads
  until all 10 echoes have arrived (`ECHOED_BY`, the same terms as
  `END_BY` before). It fails if the response ended before its client
  left, with or without an end line. It then aborts the request, as a
  client that has read what it wanted, and reads the actor's last
  snapshot until it serves no call, watches no reader and has no
  `~watch` timer. The bound is `CALL_OVER_BY`, 20 s:
  - Golem's 2 s session cleanup (`cleanup_timeout`);
  - two looks (the look that ends the call, then the look that lets
    the inbox go), each the 8 s cap plus decision 681's 1 s for the
    metadata read and the wake-up.

  The check's polling is no term: only a read begun past the bound
  that finds the call not over fails.

  The check reports whether the router's own `end` wire arrived or
  the watch ended the call. Mutant `watch-blind` (the watch reads no
  reader) leaves the call served for good, the original symptom. This
  also takes about 3 minutes off every verdict's IB-G1 (r1: its last
  echo at 01:56:08, its body cut at 01:59:31).
- 2026-12-27: ticket 26 (an actor hanging in `complete_promise` for a
  router whose caller went away) is not this path. It was closed by
  fe8884f, and its path is gone: a router makes no promise and awaits
  none, and a call's end goes to its inbox by a trigger (README,
  "A router now makes no promise and never awaits one").
  `router-caller-gone-then-end` keeps it checked.
- 2026-12-28: s279b, the verdict on 06dbddf5 (logs in
  `/Users/john/.tmp/agent-a823-logs/t279/s279b/`):
  - `watch-blind` failed exactly IB-G1, and the control (IB-G1 to IB-G4)
    passed.
  - IB-G1 passed in the shared part and in the control. Its passing
    state reads ended 20,029 ms and 18,779 ms after the client left.
    Each oplog read took 7 to 10 s, so that time is the read's end,
    not the call's; each passing read began within the bound.
  - The shared part failed only on `trigger-at-kept`, a fault of that
    check (ticket 284), which lands with this one.
