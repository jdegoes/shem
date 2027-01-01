---
id: 501
title: "Golem: attach-past-budget's post never settles on a response cut mid-body, so the check exits with no result line"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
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
