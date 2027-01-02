---
id: 540
title: "Cloudflare: stream-bounds' SB-CF3 and SB-CF5 lose their refuse request (socket closed) under load"
state: closed
kind: bug
area: [provider-cloudflare, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823
---

## Problem

In a Cloudflare `npm test` run for ticket 511, `test/stream-bounds.mjs`
failed SB-CF3 and SB-CF5 with the same error. Core's whole `npm test`
was running on the same machine at the time:

```text
Error: fetch failed (POST /refuse/alone/15000, 6555 ms in:
  SocketError UND_ERR_SOCKET other side closed)
    at send (test/send.mjs:33:21)
    at async dispatch (test/long-poll.mjs:32:7)
    at async test/stream-bounds.mjs:156:15
```

SB-CF3 failed the same way on `POST /refuse/cap/15000`, 6558 ms in.
Miniflare closed the test Worker's own connection about 6.5 s into the
request that sets up the refusal window. Shem's routes never saw that
request. The kept output is in
`/Users/john/.shem-test-failures/test-2027-01-01T16-26-55-965Z-4s5zJ0/stream-bounds.mjs.log`.

One run of the file on its own afterwards passed all 7 checks in 53 s,
on the same tree (a snapshot of ticket 511's branch).

## Expected

Either the refuse request gets an answer under load, or the check
fails saying what closed the socket. It should not fail as a socket
error in the test's own setup.

## Plan

- Find which side closes the socket at about 6.5 s: Miniflare's
  dispatch, the test Worker's `/refuse` handler (`long-poll-worker.mjs`),
  or an abort in `send.mjs`.
- Ticket 511 does not reach this. Its Cloudflare change is one
  provider field, `implementationOf`, which only `GET /<actor>?modes`
  reads.

## Found: workerd closes the kept-open connection, unread

Workerd closes it, not the front Worker or Miniflare's dispatcher.

- `send` uses Node's `fetch`, which keeps its connections to workerd
  open. Miniflare's dispatcher is not on that path, and the Worker
  never saw the request.
- Workerd's HTTP server (KJ's) closes a kept-open connection once no
  request has come on it for 5 s, its pipeline timeout. When workerd's
  thread stalls, that timer and a request written on the connection
  meanwhile are both due when the thread goes on, and the timer fires
  first. The connection closes with the request unread: "other side
  closed", no byte of an answer.
- In the failing run the stall was the isolate's own. SB-CF3 and SB-CF5
  stream elements of 100,000 and 9,000,000 characters, and under core's
  whole suite beside it their isolate ran about 5.6 s without a break.
  The caller's lease renewals, every 1 s by `setInterval`, came first
  at +6.60 s. Their first renewal came 45 ms after the close: the
  isolate's overdue timers firing once the thread went on.

Reproduced by order, with workerd stopped by its own PID (SIGSTOP, then
SIGCONT) after a request was answered on a kept-open connection, and a
second request written on it during the stop:

| Idle before the stop | Stopped | Second request |
| --- | --- | --- |
| 100 ms | 4.5 s | answered |
| 100 ms | 5.0 s | other side closed |
| 100 ms | 6.0 s | other side closed |
| 3.0 s | 2.5 s | other side closed |
| 1.0 s | 4.5 s | other side closed |

A busy isolate gives the same: a Worker's loop of about 9 s, the second
request written 0.7 s after the first's answer, closed at the loop's end.

Connections that workerd closes itself (`Connection: close`) are no
way out: each of 300 such requests still left a port of this process in
TIME_WAIT, as `dispatchFetch`'s do, where `send`'s kept-open ones
left none.

## Fix

- `test/send.mjs`: an idempotent request whose kept-open connection
  workerd closed unread is sent again. Idempotent means a GET or HEAD,
  or a request carrying its own idempotency key, which the provider's
  dedupe answers once (RFC 9110, 9.2.2). No byte of an answer does not
  prove workerd never read the request, so an unkeyed write is never
  sent again: it fails as before (the coordinator, 2027-01-01). The
  close is "other side closed" on a socket that had read earlier
  answers, with no byte of this one. Each resend
  takes one such connection out of the pool. A connection never
  answered on, or a streamed body, is not sent again: its close is the
  request's failure. No bound is raised. `IDLE_CLOSE` (5 s, as measured)
  and `resent` are exported for the check.
- `test/send-check.mjs`:
  - SC-1: a request written on a kept-open connection, workerd stopped
    `IDLE_CLOSE` with it unread, is answered once workerd goes on, sent
    again once. With `send` as on main it failed, "fetch failed (GET
    /second, 5003 ms in: SocketError UND_ERR_SOCKET other side closed)".
  - SC-2: a request workerd read on a new connection, workerd then
    killed, is not sent again: it fails, "other side closed". With the
    resend widened to any connection by hand, SC-2 failed
    (ECONNREFUSED, a resend to no workerd).
  - SC-3: an unkeyed POST in SC-1's order is not sent again: it fails,
    "other side closed". With the resend made regardless of the
    request by hand, SC-3 failed (the POST was answered).
  - SC-4: the same POST carrying its own idempotency key is sent again
    and answered.
- `test/stream-bounds.mjs`: its refusals (`/refuse`, the request SB-CF3
  and SB-CF5 lost) carry their own idempotency keys, and the test
  Worker answers a key's second delivery without setting the refusal
  again. That dedupe is what keeps a resent refusal harmless, so it has
  a check and a mutant (the coordinator, 2027-01-01):
  - SB-CF8: a refusal delivered twice with one key, the second asking
    for an hour, is still refused for at most the first's 20 s. Its
    control: a third delivery with a new key does set it again.
  - `test/stream-bounds-mutants.mjs`, `refuse-dedupe-dropped`: the
    Worker sets a refusal on every delivery. Caught by SB-CF8 alone, in
    its words ("a second delivery of the refusal's key set it again").
- `test/stream-bounds.mjs`'s reads (`/runs`, `/held`, `/trace`,
  `/fnkeys`, `/refusal`) go as GETs, which `send` may resend. Ticket
  522's sighting lost `begun`'s read of `/runs`, then a POST. Its writes
  stay POSTs. A long poll's own request (`/__poll`, `test/long-poll.mjs`)
  is still a POST, so it is not resent.
- Cloudflare's `npm test` under its lock passed, with `send-check` and
  `stream-bounds` in it, before SB-CF8 was added. SB-CF8's files then
  passed through the runner.
- The busy-isolate order above, on the fixed `send`: answered, 8.9 s in.

## Log

- 2027-01-01: investigated (agent-a19f); still open. Nothing waits
  here: `/refuse` is answered at once by the test Worker, with no
  bound involved. It failed because the connection closed. Kept trace:
  both checks' refusals failed together, 6555 and 6558 ms in. The
  objects' next event, a lease renewal, came at +6.60 s, so the
  isolate was alive. Two causes were tried and neither reproduced:
  - Load: four copies of the file at once beside eight CPU burners all
    passed.
  - A stale kept-open socket: a probe blocked the test process's event
    loop for up to 12 s between two `send`s to one Miniflare, and each
    request was answered.
  The check now says where such a failure came from. The Worker traces
  each refusal's arrival (`refuse`, in the printed trace), and a failed
  check prints the test process's longest event-loop delay. The next
  failure shows whether the Worker saw the request, and whether this
  process was stalled rather than the runtime.
- 2027-01-01: seen again (agent-a19f), in ticket 522's Cloudflare
  `npm test` at f703a2550, beside core's suite and another Cluster
  suite. This time SB-CF3 and SB-CF5 failed on `begun`'s `POST /runs`,
  5095 and 5097 ms in, with `UND_ERR_SOCKET other side closed`. The
  objects' next event, a lease renewal, came at +5.14 s. This
  process's longest event-loop delay was 204 ms. The same file run
  alone at that commit passed all 7.
  - Not ticket 547's shape (the runtime lost under a live request).
    Miniflare restarts workerd after a crash, and a restart loses the
    test Worker's globals, the trace among them. Probe: this file at
    f703a2550, its own workerd killed by PID (SIGKILL) about 5 s in.
    SB-CF3 and SB-CF5 failed with `TypeError: terminated`, and each
    trace said "no trace: its call was not seen opening". The kept
    failures kept their traces, so their isolate survived.
  - Lead, not yet followed: both times the connection closed just
    before a lease renewal, 45 ms before it here and 45 ms before it
    on the first failure (6555 ms and +6.60 s). Look for a bound of
    about 5 s on the connection's path, or something the renewal does
    to it: the front's mid-call bound or lease in the test's config,
    undici's or workerd's keep-alive or headers timeout, or Miniflare's
    dispatcher.
- 2027-01-01: found and fixed (agent-a823): workerd's 5 s idle close of
  a kept-open connection fired, after a stall of its thread, before it
  read a request written meanwhile; `send` sends such a request again.
