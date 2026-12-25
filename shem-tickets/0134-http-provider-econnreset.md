---
id: 134
title: "Http.provider dies on ECONNRESET of a stale pooled connection"
state: closed
kind: bug
area: [core, http]
assignee: agent (tickets 125, 134, 33)
created: 2026-12-24
updated: 2026-12-24
decisions: [596, 726]
resolution: fixed
closed_by: 1ca44637
---

## Problem

Shem's Http provider turns a failed fetch into a defect.
code/shem/src/shem/Http.ts wraps its requests in `tryPromise` with
`Effect.orDie` (lines 884 and 979, `posted`). So an ECONNRESET of a stale
keep-alive connection kills the caller.

Found tracing T65-CL1 and T71-CL1 (code/shem-cluster/test/ticket65.ts:105,
ticket71.ts:197), whose ECONNRESETs came from the tests' own raw fetch. A
keep-alive race under event-loop stalls is suspected and unverified.
Ticket 123 tracks those Cluster failures.

Evidence: /Users/john/.tmp/coordinator/landing-32.md (the Http.provider
item), tickets 123 and 105.

## Expected

A reset connection is a typed failure, and the call is resent only where
that is lawful: attach and read are idempotent; submit only with its
idempotency key.

## Plan

Map a connection reset to a typed error, and resend once on a fresh
connection for the idempotent requests, keeping the others' failure typed.

## Done when

- A core test with a server that resets a pooled connection shows an
  attach resent and an unkeyed post failing typed, not as a defect.
- Mutants for each are caught, and the guide's HTTP section says it.

## Log

- 2026-12-24: fixed, decision 726. Root cause, from source:
  `Http.provider`'s `post` handed `fetch`'s rejection (Node's
  `TypeError: fetch failed`, its `cause` an `ECONNRESET` or undici's
  `UND_ERR_SOCKET`) to `Effect.tryPromise`'s `catch: (e) => e` and then
  `Effect.orDie`, in `respond` (every call and attach) and `posted`
  (creation, submission, trigger, cancel). So a reset was a raw defect.
  Now:
  - `resetOf` reads a reset (`ECONNRESET`, `EPIPE`, `UND_ERR_SOCKET`)
    from the failure or a cause under it; `lostOf` makes it `Unavailable`
    (`Unconfirmed`, `ran: true`), naming the actor or function of the
    request's path. Any other failure is as it was.
  - An attach's requests (`decode.receipt`) are sent once more when the
    connection is reset before any answer, unless the request was aborted
    or its body streams. Nothing else is resent: a call made again may run
    again (ticket 126), and a submission makes a new receipt each time,
    so "submit with its idempotency key" is not lawful to resend today.
- Test: `test/ticket134-reset.ts` (a Node server over `Http.handler`
  that resets the next request with a TCP RST). RST1: an attach reset
  once is resent and answers 11, the server answering it once. RST2: an
  unkeyed call reset once fails `Unavailable` (`actor`, `rst134`,
  `Unconfirmed`, `ran: true`), is not resent, and the next call gives
  22.
- Mutants, `test/reset-mutants.mjs` (in `npm test`), each seen caught in
  its own words: `not-resent` by RST1 ("the attach was not resent"),
  `reset-a-defect` by RST2 ("died otherwise than Unavailable"),
  `calls-resent` by RST2 ("it was resent"); the self-test (a 409 read as
  a defect) left RST2 passing.
- The server cannot tell a stale pooled connection from any other
  reset, so the test resets the next request whichever connection
  carries it.
- Not in scope, filed as ticket 142: a reset mid-answer (the body's read
  fails) is still a defect, and a refused connection (`ECONNREFUSED`,
  provably not sent) is still a raw defect rather than `NotStarted`.
- T65-CL1 and T71-CL1 (ticket 123) reset in the tests' own raw `fetch`,
  which this does not touch.
- Runs: core `npm test` twice and `npm run properties` (all 227
  passed). The first `npm test` failed ADV79-1 (filed as ticket 143)
  and the types suites, which compile the provider packages, whose
  `node_modules` this worktree lacked (installed, they passed in the
  second); the second failed flue F4, a silent exit (ticket 143 too).
  Neither runs `Http.provider`. shem-cluster's `npm test` ran with its
  storage saturated (its gates measured ρ 1.00, other agents' runs and
  a Golem server loading the machine) and hung in most suites, as ticket
  123 records; it was stopped. Its five suites over `Http.provider`
  (ticket21, ticket25, held-bound-http, ticket65, ticket71) then each
  passed alone. shem-cloudflare, reinstalled, typechecks; no suite of
  it runs `Http.provider`.
