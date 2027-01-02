---
id: 624
title: "Cloudflare: ADV84-CF1 failed in main's full suite, its store-peek long poll closed by the other side 2.6 s in"
state: open
kind: bug
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Main's full verdict for Cloudflare (agent-459, at 11b40c7f4, under
Cloudflare's lock from 03:46 EST on 2027-01-02, beside core's verdict
and Cluster's suite) failed one check. Its properties passed, and so
did the rest of `npm test`.

`test/adversarial84.mjs`'s ADV84-CF1 ("an alarm run again after being
cut off mid-send sends the outbox its first run stored") failed with:

```text
fetch failed (POST /store-peek/start84%2Farg%3A, 2583 ms in:
SocketError UND_ERR_SOCKET other side closed)
```

That request is the test's long poll of what `start84` has stored
(`test/store-peek.mjs` `until`, "start84's trigger sent"), made to the
first Miniflare before the cut. A look is answered when the stored
state changes, or after 1 s. This one had its socket closed by the
other side, 2.6 s in. The check makes this look in each of its two
rounds (cut after the first send, then after a quarter); the output
does not say which round it was. In either, the look comes before
that round's cut, restart and verdict. The file ran 158.4 s, its
longest silence 4.9 s. No open
ticket names ADV84, store-peek or this error. Tickets 540 and 576
(closed) fixed other "other side closed" cases.

Kept in `code/shem-cloudflare/evidence/ticket-624/`:
`adversarial84.log.gz` (the failure's output) and
`suite-cloudflare-test.log.gz` (the suite's log).

## Unverified

- Whether workerd closed the connection (it restarted, or it dropped
  an idle keep-alive socket that `send.mjs` reused) or Miniflare's
  dispatch did. Nothing in the kept output says which.
- Whether it comes from load alone.

## To do

- Find, by order, which side closed the socket and why. Fix it, or
  show it is the check's.

## Log

- 2027-01-02: filed by agent-459, from main's full Cloudflare verdict:
  a failure no open ticket held.
