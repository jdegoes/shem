---
id: 117
title: "Cluster: a request to a runner's HTTP API can end in a reset connection, not a typed end (a receipt attachment, ticket70; a timer cancel's check, ticket71)"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent
created: 2026-12-20
updated: 2026-12-25
decisions: [782]
resolution: fixed
closed_by: decision 782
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

## The same reset in ticket71

`test/ticket71.ts`, T71-CL1, fails under load with the same shape:

```text
Cause([Die(TypeError: fetch failed (cause: Error: read ECONNRESET))])
```

T71-CL1 sends a Trigger-At call through runner A and lists it with
`calls` and `inspect`. It then cancels pending timers through runner B
(`POST .../timers/<id>/cancel`), racing cancels on A and B against the
timers' time, and reads the actor's count over HTTP. Which request was
reset is not known: ticket71's built test had no fetch logging. The
cancel is a candidate, not a finding.

Counts (Cluster's full `npm test`, width 8, nice 19, each started at a
1-minute load under 8, 2026-12-20):

| Tree | Reset | Of runs | Where |
| --- | --- | --- | --- |
| Main | 4 | 9 | ABBA2 r3-6, r4-10, r4-11; rolling-suite s6 |
| Ticket 32's branch | 1 | 10 | window7b's Cluster stage (22:37) |

Main's ticket71 failed once more, in ABBA2 r2-2, with an assertion
("Expected values to be strictly equal"), not a reset. That one is not
counted here. The logs are in /Users/john/.tmp/t32-env/abba2/,
/Users/john/.tmp/t32-env/rolling-suites/ and
/Users/john/.shem-test-failures/test-2026-12-21T03-38-09-250Z-4owzqe/.

Hypothesis, not traced: both tests' resets share one cause, a runner's
HTTP server closing a request's connection when the request's fiber is
interrupted or times out under load, instead of writing a typed answer.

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
- ticket71's reset is traced too: which request, and whether it has the
  same cause as ticket70's. Both of its HTTP callers end with a typed
  answer.

## Resolution (2026-12-25)

The cause, traced: Node's own keep-alive timer, not the cancel and not
an interruption. Cluster's full suite ran with a preload that recorded
every server and client socket's history and the stack of whoever
destroyed a server socket (`net.server.socket`,
`http.server.request.start` and `response.finish`, undici's
`sendHeaders` and `request:error`; build output only). Its one reset,
in ticket70, times in ms from the test's start:

| ms | Event |
| --- | --- |
| 5691 | the client sends the submit on a new connection |
| 6144 | A's server finishes the submit's response; the connection idles |
| 22327 | the client sends the waiting attachment on that pooled connection |
| 22332 | A's server destroys it: Node's `socketOnTimeout`, from a timer |
| 22334 | the attachment fails `read ECONNRESET` |

The process had stalled about 16 s past the connection's 6 s keep-alive
timeout (5 s and its 1 s buffer) under the suite's load. Node runs that
timer in the event loop's timers phase, before the poll phase reads
what has arrived, so the attachment, written as the loop resumed, was
in the socket unread when Node destroyed it. The client's own idle
timer (4 s) had not run for the same reason. The cancel through B came
later and played no part. A deterministic repro: a request, then the
loop blocked 7 s inside an I/O callback, then a request at once on the
same connection, resets every time; blocked inside a timer instead, it
does not (the poll phase reads the request first).

The fix: `guardKeepAlive` (core, `internal/keep-alive.ts`) on every
Node HTTP server Shem makes: `shem serve`'s (`cli/serve.ts`), a Cluster
runner's HTTP port (`listen`) and the Cluster example's admin port
(`src/main.ts`). With a `timeout` listener Node leaves an idle
connection to the server. The guard closes it a turn later
(`setImmediate`, after the poll phase), and only if it read no byte
meanwhile. A request that came in is served, and its answer restarts
the connection's keep-alive timer.

Checks, each failing before the fix:

- core `test/keep-alive.ts`, on `shem serve`'s server with a 300 ms
  keep-alive timeout: KA0 (a plain Node server resets the request, so
  the shape reaches the race), KA1 (the request is answered) and KA2
  (an idle connection still closes, never before its timeout). Mutants
  (`test/keep-alive-mutants.mjs`), each caught by name: the guard left
  out of `shem serve` and closing at once (KA1), never closing (KA2),
  and a self-test left uncaught.
- Cluster `test/keep-alive.ts`, KAC1, on a runner's HTTP port with
  Node's timeouts and a 7 s stall: answered. Mutant
  (`test/keep-alive-mutants.mjs`): the port without the guard, caught
  by name.

ticket71: its reset did not recur in the traced run, so which of its
requests was reset is still not named. Every request in it goes to a
runner's HTTP port, as in ticket70, and its error has the same shape
(`read ECONNRESET` from fetch). The only server-side reset found on
that port is this one. KAC1 checks the port for every route, since the
guard runs before any route. This is inference, not a trace.

The guide already said what a waiting attachment answers after a
cancel. It now names the case of a cancel through another runner
(`409 {"interrupted": true}`) and the servers' keep-alive law. The
website's HTTP guide and Cluster page say the same.
