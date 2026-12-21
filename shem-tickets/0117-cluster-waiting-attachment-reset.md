---
id: 117
title: "Cluster: an attachment waiting on a receipt can end in a reset connection, not a typed end, when the call is cancelled through another runner"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-20
updated: 2026-12-20
decisions: []
resolution: null
closed_by: null
---

## Problem

`test/ticket70.ts` (code/shem-cluster), T70-CL1, sometimes fails under
load with the caller's connection reset:

```text
Cause([Die(TypeError: fetch failed (cause: Error: read ECONNRESET))])
```

The flow T70-CL1 checks:

1. Two runners (A and B), each with its own HTTP port.
2. A `hold` call stays running.
3. An attachment waits on its receipt through A's HTTP port: `POST
   <A>/t70counter/<id>/hold/receipts/<handle>`.
4. The call is cancelled through B: `POST <B>/.../hold/receipts/<handle>/cancel`.
5. The waiting attachment must answer `409 {"interrupted": true}`.

A caller of Shem's HTTP API should always get a typed end (an answer
with a status and a body). A raw connection reset is a wrong answer's
shape, not latency: the caller cannot tell a cancelled call from a lost
runner.

The request that was reset (2026-12-20 21:49, main f66eb637's tree,
built `ticket70.js` with a fetch wrapper that logs each failed request;
build output only):

```text
# diag fetch failed after 1630 ms:
  POST http://127.0.0.1:38061/t70counter/arg%3A%7B%22start%22%3A0%7D
    /hold/receipts/c-9bb09b52-8935-5f8c-b69f-906613f40264:
  ECONNRESET fetch failed
```

This is the waiting attachment (step 3): it was reset 1630 ms after it
was sent.

## Evidence

Every run was Cluster's full `npm test` at width 8, nice 19, started at
a 1-minute load under 8 with no other test runner, all on 2026-12-20.

| Tree | Failed | Where |
| --- | --- | --- |
| Ticket 32's branch | 2 of 11 runs | ABBA1 runs 1 and 4 (08:43, 08:58) |
| Main | 1 of 11 runs | rolling-suite 3 (21:48) |

- Ticket 32's branch: the two ABBA1 runs ran before the fetch wrapper,
  so the failing request is not named there. Logs:
  /Users/john/.tmp/t32-env/abba/1-branch.log and 4-branch.log.
- Main: log /Users/john/.tmp/t32-env/rolling-suites/s3-main.log.
- Run alone, ticket70 passed 3 of 3 on each tree.

- Ticket 32's rolling suites (2026-12-20, branch, width 8, load 5–6.3)
  named two more resets, each on the same waiting attachment
  (`POST …/t70counter/…/hold/receipts/<handle>`): suite s4 after 373 ms
  (port 37002) and suite s5 after 382 ms (port 21081). The reset's delay
  therefore varies (373, 382 and 1630 ms). Counts so far: ticket 32's
  branch 4 of 14 Cluster suite runs, main 1 of 14. Too few to attribute
  to either tree; worth more runs once this ticket has an owner.

## Hypotheses (not traced)

- When the call is cancelled through B, the cancel's interruption
  reaches A's HTTP handler fiber for the waiting attachment. A's
  handler is then interrupted, and the server closes the socket instead
  of writing the `409 {"interrupted": true}`. Under load the
  interruption can win the race against the handler's own read of the
  call's end.
- Or A's server drops the connection for another reason under load,
  such as a request, headers or keep-alive timeout while the attachment
  waits.
- 1630 ms may be the time from the attachment to the cancel. That is
  not measured; the test does not log when it sends the cancel.

## Done when

- The cause is traced, with timestamps for the attachment, the cancel
  and the reset.
- A waiting attachment always ends with a typed answer. A cancelled
  call answers `409 {"interrupted": true}`, and a runner that cannot
  answer gives a typed unavailable end, never a reset connection.
- A check reproduces the reset, for example by delaying the attachment
  handler's read of the end until after the cancel. The check is caught
  before the fix and passes after it.
- Shem's guide states what a waiting attachment answers when its call is
  cancelled through another runner, if it does not already.
