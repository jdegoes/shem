---
id: 624
title: "Cloudflare: ADV84-CF1 failed in main's full suite, its store-peek long poll closed by the other side 2.6 s in"
state: closed
kind: bug
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: [1420, 1421]
resolution: "fixed: a store-peek look goes as a GET, which send resends after workerd's idle close, as ticket 576's long poll; every other read sent as an unkeyed POST over a kept-open connection made a GET or keyed, and a gate flags the next"
closed_by: agent-ae3e45c1ff0b4a32a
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
- 2027-01-02: which side, by order. workerd closed it: its idle close
  of a kept-open connection, the case of tickets 540 and 576. `send`
  sends a request again after that close only when it is idempotent (a
  GET or HEAD, or keyed), and a store-peek look went as an unkeyed
  POST (`test/store-peek.mjs`), so it failed. Ticket 576 made the wait's
  long poll a GET and left this one. The failing look was made 2.6 s
  into its send, on a connection idle about 2.4 s before it, while the
  isolate was busy with start84's kick and many84's 2000 timers
  (many84 `go` at 08:49:15.343, the failure about 0.5 s later): 5 s
  idle in all, workerd's idle close. That timing is inference from the
  log; the fail-first below makes the order.
- 2027-01-02: fixed (decision 1420). A look is a read: it goes as
  `GET /store-peek/<name>?look=<JSON>`, what it asks in its query, and
  the object reads it from there (`test/store-peek-worker.mjs`).
  Fail-first, `test/send-check.mjs` SC-6 in SC-5's shape (a look
  written on a kept-open connection while workerd is stopped by its PID
  past its idle close): with main's POST, "fetch failed (POST
  /store-peek/sc6%2Farg%3A, 5003 ms in: SocketError UND_ERR_SOCKET
  other side closed)", ADV84-CF1's words; with the GET, answered, sent
  again once. Mutant `peek-as-post` (`test/send-check-mutants.mjs`),
  caught by SC-6 alone. Not a Miniflare or workerd bug: the idle close
  is workerd's documented default, and `send` already handles it for
  reads. send-check's manifest bound scales with its sixth check, not
  raised. Evidence added: `send-check-fail-first.log.gz`,
  `send-check-fixed.log.gz`, `send-check-mutants.log.gz`.
- 2027-01-02: the sweep (the third such failure: 540, 576, 624). Every
  test helper in every package that makes a read as an unkeyed POST to
  a server that can close an idle kept-open connection.
  - Cloudflare, through `send` (kept open, to workerd): 46 calls, 20 of
    them POSTs. Made GETs (the test Worker's own routes, which read no
    method): `actor-stream-bounds.mjs` `/stats` and `/reattach`;
    `function-table.mjs` `/t/state` and `/t/keys`;
    `properties-crashes.mjs` and `properties-refusals.mjs` `/count`;
    `adversarial86.mjs` `/stalled`. Keyed (a Shem method that only
    reads, with a fresh `Idempotency-Key`): `adversarial79.mjs` peek
    and count, `adversarial80.mjs`, `84`, `85` and `86` count (84's
    ping too), `adversarial83.mjs` count, and `properties-timers.mjs`
    status and log. Keyed as an attach, harmless twice (ticket 134):
    `ticket32-retention.mjs`'s attaches. Left unkeyed, with the reason
    in the file: `properties-crashes.mjs` and `properties-refusals.mjs`
    status and log calls, since a key would add the storage writes
    those checks count and cut at, and each is asked until it is
    answered 200. Writes marked `/* write */`, never sent again:
    the rest, including `ticket32-retention.mjs`'s `/store-reads`,
    which resets its count, so it is not harmless twice. Requests the
    Shem client makes through `send` (`Http.provider`'s `fetch`) are
    the client's to key (decision 714), not a test helper's.
  - Console: `test/integration/web-backend.test.ts` and
    `connect.test.ts` `post` (`/console/settings/test` and
    `/console/whatif` are reads, POSTs by the console's API) went over
    global `fetch`'s pooled connections to the in-process web server,
    which has no keep-alive guard. They now go on a connection of their
    own, closed after it, as the fixture's do (ticket 398). There is no
    record of such a failure there: this is inference.
  - Cluster: attach, `open`, `get`, `ping` and `value` reads by
    unkeyed POST (`ticket65.ts`, `ticket67.ts`, `ticket70.ts`,
    `ticket71.ts`, `ticket513.ts`, `adversarial66.ts`, `e2e.mjs`). No
    change: the runner's HTTP server has `guardKeepAlive` (ticket 117),
    so it closes an idle connection only when it read nothing in the
    turn after its timeout. That is the failure's case.
  - Golem: many router reads by unkeyed POST over global `fetch`
    (`/~log`, `/~held`, `total`, `get`, attaches, `open` polls) and
    Golem's REST `workers/find`. No change: the Golem server is a
    separate process, not on the test's event loop, so the stall that
    lets workerd close a connection unread does not apply. That is
    inference, and its idle timeout is unverified. No Golem or Cluster
    evidence holds "other side closed".
  - Core (`code/shem/test`): reads over the network are GETs, and
    POST reads go in process (`handle(new Request(...))`), so there is
    no socket. Machines and the website: no POST reads.
- 2027-01-02: a gate (decision 1421). `test/post-gate.mjs`, in
  Cloudflare's `npm test`, reads every `send(` call in the test files
  that import `./send.mjs`, and an options object passed by name where
  the file defines it. It flags a POST, PUT, PATCH or DELETE that names
  no `idempotency-key` and carries no `/* write */` mark. Its mutants:
  `look-as-post` (624's own), `write-unmarked`, `attach-unkeyed` and
  `named-unmarked`. Each is flagged at its file alone.
- 2027-01-02: the properties reads, settled. The status and log calls of
  `properties-crashes.mjs` and `properties-refusals.mjs` were asked
  again after a failed request too (a status 0 answer looped like any
  non-200), so the entry above was wrong to leave them unkeyed. They
  are keyed now, as `properties-timers.mjs`'s are. A loop over them is
  a poll, for a state not there yet (settled, no run open) or for an
  object not yet answering 200 after a cut. A read with no answer at
  all is no longer asked again: it fails the case, in each of the
  three files. The count: a keyed read's writes (its call kept in the
  actor's table by its key, decision 714) are counted with the rest.
  The cut point is drawn over the clean run's writes until it settles,
  its polls' included, as it already was for what the unkeyed polls
  wrote (the file says the polling makes many writes). So a cut may
  fall in a read's write, as it could before.
- 2027-01-02: Golem's idle close, measured in SC-1's shape on a
  throwaway Golem 1.6.5 server (`scripts/golem-server.mjs`, no deploy,
  under Golem's lock, load average 50 to 67). A raw kept-open
  connection, one request answered, then left idle.
  - The HTTP API's port (the router reads' `SHEM_GOLEM_HTTP`): not
    closed in 200 s idle (run 1), nor in 600 s (run 2).
  - The REST API's port (`workers/find` and the rest): not closed in
    120 s idle (run 2). In run 1 it closed 24.29 s in, but that was the
    server exiting: its shard lease was not persisted in time (Golem
    bug G18, in John's report folder), at 09:36:31Z, and the probe's
    stall step had not begun. So Golem closes no idle kept-open
    connection within those times, and its unkeyed POST reads are not
    this bug's case. No change to them. The stall step (the server
    stopped by its PID with a request written, past an idle close) had
    nothing to race, as there is no idle close, and was not run.
  - Evidence added: `golem-idle-probe-1.log.gz` and
    `golem-idle-probe-2.log.gz` (each run's output),
    `golem-idle-probe-1-server.log.gz` and
    `golem-idle-probe-2-server.log.gz` (each server's log, run 1's with
    the G18 exit), and `golem-idle-probe-1.mjs.gz` and
    `golem-idle-probe-2.mjs.gz` (the probes). Each run also failed its
    `deps-gate after end`: the tree it ran from had no `node_modules`,
    which the probe does not use.
- 2027-01-02: landed on the rows its change reaches. The Console's
  gen-try row fails at `test/integration/events.test.ts`:115, a file
  624 does not touch. Plain main (dbc60cdf4) fails the same way, so it
  is main's, filed as ticket 639.
