---
id: 540
title: "Cloudflare: stream-bounds' SB-CF3 and SB-CF5 lose their refuse request (socket closed) under load"
state: open
kind: bug
area: [provider-cloudflare, tests]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
