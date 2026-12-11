---
id: 23
title: "Cloudflare's Worker serves no function routes"
state: closed
kind: bug
area: [http, provider-cloudflare]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-11
decisions: [391, 395, 402, 403, 404, 406]
resolution: fixed
closed_by: f678f29
---

## Problem

The Worker runs `Http.handler` (decision 402) but gives it only the
actors' definitions, so `/fn/<name>` answers 404 and `Http.provider`
pointed at the Worker cannot call a function. `Http.handler`, Cluster
runners and, since decision 404, Golem's router serve functions.

## Expected

The Worker serves `/fn/<name>` as `Http.handler` does: calls, streams,
receiving, keys and interruption, each call run in a function object so
it is kept as decision 395's calls are.

## Done when

`test/http-receipts.ts`'s `/fn/` checks pass against the Worker on
Miniflare, by hand and through `Http.provider`; they failed before.

## Log

- 2026-12-10: fixed. `host` builds the `functions` Layer with what it
  implements collected (as Golem's router lists its component's
  functions), and the Worker gives `Http.handler` a function for each,
  besides the actors' definitions, so it serves `POST /fn/<name>` with
  `Http.handler`'s own routes, statuses and wire. Each call runs in a
  function object of its own (`shem.fn/<digest of "http:<handle>">`):
  a new `/fncall` endpoint keeps the call as an actor's function call is
  kept (decision 395: stored until it has ended, run again from the
  watchdog alarm if an eviction cuts it off) and streams its answers
  back as NDJSON; elements (numbered) and interruption reach it by `/fn`;
  a request that goes away interrupts it. The caller's idempotency key
  is the call's. A name implemented from another definition than the
  actors call is not served (as `host` refuses it). No change to
  `Http.ts`. Test, failing before (every `/fn/` route 404) and passing
  after: `code/shem-cloudflare/test/ticket23-functions.mjs` (T23-CF1 by
  hand: a call, its key, an error, a stream, a function that receives,
  a bad element, 404, 400; CF2 through `Http.provider`; CF3 a function
  that receives streaming both ways at once; CF4 a caller going away
  interrupts the call in its object; CF5 a call whose function object is
  evicted mid-call runs again with its key).
- 2026-12-11: an independent audit found CF5's 409 wrong. The function
  object kept the call and ran it again after the eviction, but the
  Worker's port had no way back to it (`lost` undefined), so the caller
  heard interruption while the call completed, answered to no one. On
  Golem a recovered worker answers its caller. Cloudflare can reconnect:
  an evicted object is created again on its next request, with its
  storage. The Worker's port now reconnects when the object is lost
  mid-call (`/fnattach`, backing off from 50 ms to 5 s for up to 40
  tries, about three minutes): the call kept there runs again now, from
  its start, with its key and what was sent it, and the caller skips
  the elements it already had and hears the real end, as a receipt
  re-attached would. An end answered while no caller was attached is
  held a minute for one reconnecting. The same holds for an actor's
  method whose object is evicted mid-call (`/reattach`: the actor
  restored from its snapshot goes on with the invocation) and for an
  attach to a receipt cut off (attached again, the record read from its
  start). Tests, failing before and passing after:
  `test/ticket23-functions.mjs` CF5 (now: 200 with the real result, run
  twice with its key, not a third time from the alarm) and CF6 (a stream
  evicted mid-call: each element once, then its end);
  `test/evicted-mid-call.mjs` (an actor's unary and streaming methods
  evicted mid-call answer their real end, the function call they waited
  on run once).
- 2026-12-11: two gaps the coordinator found in that fix, closed. (1)
  The end answered while no caller was connected was held a minute in
  memory: a caller reconnecting after the minute, or after a second
  eviction between the end and the reconnect, heard interruption
  although the call had succeeded. The end of every call or invocation a
  caller waits on over a request is now kept in its object's storage
  (`cend:<handle>`), in the same write as the end itself (an actor's
  snapshot; a function object's forgetting the call), so no eviction
  falls between them, and read by a reconnecting caller (`/fnattach`,
  `/reattach`) when the call is no longer there. It is kept 15 minutes
  and then collected by the object's alarm; a caller stops reconnecting
  after 40 tries or 10 minutes, whichever is first, so no reconnect can
  outlive the end it reads. (2) A caller that cannot reach its object
  for 40 tries (about three minutes) hears interruption (409 over HTTP),
  and the call is told to stop, as a caller of an actor that Golem
  cannot reach hears interruption (a wire Golem refuses ends its
  invocation interrupted, adversarial pass 83). Tests:
  `test/reconnect-bounds.mjs` RB-CF1 (every reconnect refused for 75 s
  while the watchdog alarm runs the call again to its end: the caller
  hears `200 "slept"`) and RB-CF2 (the object evicted again after the end
  and before the reconnect: the same); RB-CF3 (reconnects refused for
  good: 409 after 40 tries, within five minutes);
  `test/evicted-mid-call.mjs` EMC-CF3 (an attach to a receipt evicted
  mid-stream hears each element once, then its end; failing before
  017d1eb).
- 2026-12-11: a second audit's findings, fixed. (F8) A reconnecting
  caller could hear a wrong answer: an element answered while no caller
  was connected was dropped (only an end was held), and `/fnattach`
  attached to a run already under way while the Worker skipped as many
  elements as it had passed on, so the audit's probe heard element 1,
  then the end of a run again, element 2 gone; a run again of a function
  whose output differs (a model's stream) spliced two runs. The object
  now names each run (`{"run": id}`) and numbers its elements and its end
  (`n`), and replays the run under way to a caller that attaches; the
  Worker passes on exactly one run's elements, each once, then that
  run's end, and where it cannot (another run after it had an element,
  or an element missed) its caller hears interruption while the call
  goes on: the Worker detaches first (`/ackend` before the end), so its
  request ending does not interrupt the call. An end claims only the
  elements its object sent before it, so an element numbered and sent
  after its end is dropped, as decision 307 says, not taken for one
  missed. Effect Cluster gives no better: a function call rerun after
  its runner dies answers under the same ids and skips by position, so
  there was nothing sound to match. (F9) Every end was kept in `cend:`
  for 15 minutes and every alarm read every kept end. The Worker now
  acknowledges an end it read (`/ackend`), which deletes it; an end held
  in memory for no caller is still kept; collection reads only the due
  expiry marks (`cexp:<due>:<handle>`, a ranged list with a limit). (F10)
  A `/fn/` request waited with no bound on a functions Layer that never
  builds, so `Http.provider`'s `trigger` waited for ever; it now waits
  30 s, then is answered 503 with `Retry-After: 5`, which `Http.provider`
  reports as a defect naming the 503. A caller that gives up
  reconnecting no longer stops the call: it goes on to its end, as on
  memory, SQLite and Cluster. Tests, each failing before:
  `test/reconnect-streams.mjs` RS-CF1 (the probe: element 1, then
  interruption), RS-CF2 (a caller reconnecting during the run again is
  given its elements so far, then the rest, then its end), RS-CF3 (no
  `cend:` left after the caller took it); `test/evicted-mid-call.mjs`
  EMC-CF4 (`/reattach`: a caller away while the restored actor answered
  an element hears interruption, not the end without it), EMC-CF5 (no
  `cend:` left); `test/ticket23-functions.mjs` CF6 (now one run's
  elements, then interruption; CF7, a control evicted before any
element, passes before too); `test/ticket22-startup.mjs` CF5
  (503 after 30 s; a `triggerAt` through `Http.provider` dies naming it);
  `test/reconnect-bounds.mjs` RB-CF3 (the call goes on after its caller
  gives up: run again by the alarm, it finishes after the caller hears
  409).
