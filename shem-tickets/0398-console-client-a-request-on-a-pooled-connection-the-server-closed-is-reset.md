---
id: 398
title: "Console client: a request on a pooled connection the server closed is reset, and was reported unreachable"
state: closed
kind: bug
area: [console, tests]
assignee: console-ci
created: 2026-12-30
updated: 2026-12-30
decisions: [714, 936]
resolution: fixed
closed_by: d6d7ec267
---

## Problem

Console run 52862922733 failed on macos-15-intel in
`test/integration/commands.test.ts`, "the tail's commands follow the
events". The failure came 157 ms into the test: `TypeError: fetch
failed`, caused by `read ECONNRESET`. The request was the fixture's
`dev.post`, its first call. The two tests before it ran `shem`
synchronously for about 21 s, so the test process's event loop was
held. The fixture's pooled connection had sat idle all that time, past
the server's 5 s keep-alive. The server log names no cut. Decision 935
fixed the same reset for the client's tests in `shem-client.test.ts`.

The same can happen to the console's own client, `src/core/client.ts`.
A console whose process cannot run while the server closes an idle
connection sends its next request on that connection: a laptop asleep,
or a TUI held by a long frame. The request is reset, and the client
reported Shem unreachable. Measured here against a Node server with
Shem's keep-alive guard: a fetch after holding the loop 7 to 12 s past
the timeout is reset in some runs and not others. When it happens is a
race inside the HTTP client (undici), so a real-socket test cannot
force it.

Such a request is almost always one that never reached Shem: the server
had closed the connection unread. That is not certain, though. A
connection can also be cut after the server read the request.

## Expected

- A read (GET) lost before any answer is sent once more, as browsers
  and HTTP clients resend an idempotent request, and fails unreachable
  only if that is lost too.
- A write is never sent again by the client. It fails unreachable with
  a message that says the write may or may not have been made.
- The fixture's own requests are not lost to a connection a test left
  pooled.

## Plan

- `src/core/client.ts`'s `request` resends a GET once on a lost
  connection, unless its signal was aborted. A POST fails with
  `copy.client.writeLost`.
- Writes are not resent with an `Idempotency-Key`, though decision 714
  would make a resent call or submit one call. A key would change the
  requests the console sends from the commands its dialogs print, and
  create, cancel and a timer's cancel have no such guarantee. That is
  for John to decide (decision 936).
- `test/fixture/shem-dev.ts` sends its own requests (start-up, seed,
  `post`) with `Connection: close`, so none is sent on a pooled
  connection.

## Done when

- **Unit** (`test/unit/client-resend.test.ts`): over a fetch that is
  reset as Node's is, a read is sent twice and answers. A read lost
  twice fails unreachable after two sends. A create, a call and a submit
  are each sent once, and fail with the "may or may not have been made"
  message. All five fail on the old client.
- **Integration** (`test/integration/keep-alive.test.ts`): against a
  server with Shem's keep-alive and guard, a read sent after the loop
  was held 12 s answers. It logs whether it was resent.
- `npm test` passes on this Mac and in `scripts/linux-test.sh`.

## Log

- 2026-12-30: filed and fixed from run 52862922733 (ticket 335). The
  web backend's own requests to Shem (`src/web/server.ts`, ticket 191's)
  were not changed here.
