---
id: 501
title: "Golem: attach-past-budget's post never settles on a response cut mid-body, so the check exits with no result line"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: null
---

## Problem

Ticket 481's chunk l1b ran the long-turn part on main 943d61bc6 under
the suite lock. Its control passed. Under the mutant `leave-after-end`
(a router's leave of its record forked 60 s late, not sent before its
last line), `scripts/attach-past-budget.mjs` printed `ok` for
attach-past-budget and turn-past-bound. Then, at its third check, node
exited with:

```text
Warning: Detected unsettled top-level await at
file:///.../scripts/attach-past-budget.mjs:211
await check(`attach-past-bound-running: ...
```

There was no `ok` or `not ok` line for attach-past-bound-running. The
part failed only as `golem-server: the command or this script exited
1, no check having said why`, and the mutant's judge answered HARNESS
ERROR (no result line). The same happened in chunk l1, before ticket
493's fix.

Evidence: `/Users/john/.tmp/t126-logs/g481/l1b/leave-after-end.out`
(line 8907), its server log `leave-after-end-server.log.gz` beside it,
and the kept failed run
`/Users/john/.tmp/shem-golem-failed/2027-01-01T12-34-48-963Z-96191`.

## Cause (inferred from the code, not yet reproduced)

`post` in `scripts/attach-past-budget.mjs` settles only on the
response's `end` or the request's `error`, and clears its timer on the
request's `close`. A response whose socket closes before its body ends
emits `close` (and `aborted`) but not `end`. The timer is cleared, the
promise never settles, no handle keeps node alive, and it exits with
the check's `await` unsettled. The check never reports.

No line says `pair attach 0`, so the pair's submit or its first attach
is the post that was cut.

## Plan

- `post` settles on every way a request can finish: a response cut
  before its end answers `status: 0` with why, as a request error does,
  so the check fails by its own words.
- An offline fail-first beside the check: a local server that sends
  its headers and then destroys the socket. The old `post` leaves the
  await unsettled, and the new one answers status 0.
- Chunk l1's `leave-after-end` is judged again once this lands.

## Log

- 2027-01-01: filed from chunk l1b, with the evidence above. The cut
  response itself, under the mutant, is what the check must report, not
  a fault of its own.
- 2027-01-01: the probe
  `/Users/john/.tmp/t141-tools/t501-probe.mjs` reproduced the cause
  offline. The post as on main, against a server that sends headers and
  a first line and then destroys the socket, leaves the await
  unsettled, and node exits 13. The fix is `scripts/router-post.mjs`,
  which attach-past-budget.mjs now uses. It settles on the request's
  `close` too, which comes after the response's end or in its place:
  when a response came but did not end, the answer is status 0, "the
  response was cut before its end", with the status and the body that
  came. A status-0 assertion in the check names a cut in its own words,
  with its old words otherwise. `scripts/router-post-check.mjs` (setup
  part, offline) checks P1-P4 (a whole answer, a cut, no answer, a
  refusal). Its mutant `cut-unsettled`, the post before the fix, is
  caught by P2 (no settle within 5 s).
- 2027-01-01: take lt1 (`/Users/john/.tmp/t126-logs/t501/lt1/`, under
  the suite lock 09:06 to 09:26). The long-turn control passed. Under
  `leave-after-end`, the post settled: attach-past-bound-running
  failed with "pair attach 0: the response was cut before its end
  (status 200, after 68 characters)", after its elements and its
  first running line. The check now ends with a result line, which is
  this ticket's fix. The mutant was not caught by its recorded words
  ("the end through re-attach", ": 409 "), which were written before
  the cut could be reported, so no set is recorded. Its set is null on
  main, so this lands now, and the words go to the claim the mutant
  removes (the end after the leave) in ticket 481's next take (the
  coordinator, 2027-01-01). Closed.
