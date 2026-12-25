---
id: 126
title: "A retry with a cut call's idempotency key runs the call again on most providers, so restart's advice can double an effect"
state: closed
kind: bug
area: [core, provider-cloudflare, provider-cluster, provider-golem, docs]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-25
decisions: [708, 714, 720, 721]
resolution: fixed
closed_by: 76c75d0f
---

## Problem

Found in ticket 32's `cut` work (decision 708). On cloudflare-local, a second
`POST /counterec/<key>/next` with the same `Idempotency-Key` as an earlier call
that had already ended answered 8: the effect was applied again. The first call
answered 7.

Why it matters: RESTART2 and the guide tell a client cut off by `shem restart`
(exit 3) to retry with its key. A cut can land after the call's write but before
its answer reaches the client. A retry then runs the method a second time, on
every path except Golem's outside waiter, so following the advice doubles the
effect unless the implementation dedupes by the key itself.

## What the guide says (code/shem/src/shem/README.md)

The guide is not consistent about what the key does.

- CLI "Idempotency" bullet (about line 2441): "Shem passes it to the
  implementation and does not deduplicate by it: the same key twice is two
  calls. A call cut off ... prints its key on stderr, so a retry with it lets an
  implementation that keys its effects by it do them once." This is the explicit
  contract today. core test/cli.ts:372-375 asserts it: 1001, then 1002.
- "The retry law" (about line 1174): a call with `ran: true` "may have had its
  effects, so make it again only if the method is idempotent, or with the same
  idempotency key". This reads as if the key alone made the retry safe.
- "Idempotency keys" (about line 649) promises only that child requests derive
  the same keys on a replay or a same-key retry.
- The `restart` passage (about line 2740): "A call in flight is cut (its client
  exits 3 with its key) and its work resumes". Combined with a retry, the work
  happens twice.

## Behaviour per provider

The survey was read-only: code and existing tests, nothing run live. The Golem
path in the last item has a live test, which was not run for this survey.

A second call, with the same key, made after the first call ended:

- **memory, SQLite**: runs again. Decided at: internal/local.ts:1575-1589 (a
  fresh `c-` handle per call), Http.ts:511. Kept for: n/a. Test:
  test/cli.ts:372-375.
- **Cluster**: runs again (Effect Cluster dedupes the one call's envelope id,
  `open:<handle>`, not the key). Decided at: shem-cluster.ts:2595-2601. Kept
  for: n/a. Test: none.
- **Cloudflare**: runs again (the Worker sends a fresh `xc-` handle; `cend:`
  ends are kept by handle, for reconnects only). Decided at:
  shem-cloudflare.ts:3822, 2633. Kept for: `cend:` 15 min, by handle. Test: none
  (EC-CF1 no longer retries: since ticket 125 the cut call itself resumes).
- **Golem, Shem's HTTP router**: runs again (a fresh `http-` handle; the key is
  not passed as Golem's invocation idempotency key). Decided at:
  shem-golem.ts:6811, 6853. Kept for: n/a. Test: none.
- **Golem, outside call through a waiter (`golem agent invoke
  --idempotency-key`, REST)**: answers the first call's kept end, no run; a
  retry during the run attaches to it. Decided at: shem-golem.ts:2010-2033
  (attachRetry), 5632-5646 (waiterCall). Kept for: receiptRetention, 24 h by
  default. Test: scripts/outside-retry.mjs OR-a, OR-b (live).

Golem's waiter path has a fallback: when the key cannot be read (G40, an
argument over 1 MiB), it uses a fresh key, so a retry is another call, logged as
`outside-key-unread`.

Unverified: OR-b reuses the waiter's name, so Golem's own dedupe of a finished
invocation may also be what answers there.

## Options

- (A) Make the key a dedupe key everywhere, as Golem's waiter path already is.
  The first call's end is kept by (actor, key, method, key), for the receipt
  retention. A same-key call during the run attaches to it; one after the end
  gets the kept end; one after the retention runs again. This needs:
  - a record per key on memory and SQLite (the store's receipts, found by key);
  - the same on the Cluster entity and the Cloudflare object (a `key:` record
    beside `cend:`);
  - the Golem router passing its key into the same path. It costs storage for
    every keyed call, and its laws ("the same key is one call, within the
    retention") would replace the CLI bullet and core's cli.ts check.
- (B) Keep the contract (the key is the implementation's) and fix the docs:
  - the retry law says the key makes a retry safe only for an implementation
    that keys its effects by it;
  - the `restart` passage says a cut call may have run, so a retry with its key
    runs again unless the implementation dedupes;
  - the Golem outside path is documented as the one place Shem dedupes, and why
    (Golem's CLI retries). It also needs a cross-provider law test: same key
    twice, after the end, gives two runs, on every provider except the Golem
    waiter path.

## Done when

- One contract, stated once in the guide and kept by every provider (or by every
  provider but a documented exception).
- A deploy-style test asserts it per provider: a same-key call after the end,
  and one during the run.
- The CLI help, the retry law and the `restart` passage agree with it.

## Log

- 2026-12-25: Cluster's full suite, run on `origin/main` (e6106372) and on
  this branch at once beside a Golem suite, failed four files on the
  branch only (`/Users/john/.tmp/t126-logs/m-cluster-test-1.log`; base
  `base3-cluster-test-1.log`). Run together, all four passed on both
  (`m-cluster-files-1.log`, `base3-cluster-files-1.log`). What each failing
  step hit, and why none reaches the same-key path: every new branch in
  `ActorHost` (`retried`, the `kept` record, `answer`'s bookkeeping) is
  gated on the invoke wire's `keyed`. Only a client's `openCall` or
  `submit` sets that, and only when its caller gave the key (`KeyGiven`).
  For a call without it, an interrupt's `callerLeft` deletes the incoming
  call and closes it as before, and `retryLeft` finds nothing.
  - T70-CL1: `fetch failed (ECONNRESET)` in the test's raw `req`, whose
    requests carry neither `Idempotency-Key` nor `Shem-Key`. The router
    then takes a fresh key with `keyGiven` false, as on base. The reset
    is the HTTP server's socket, under load (a 52 s silence; base's file
    had a 68 s one). Ticket 105.
  - LO14: the SQLite lock store's lease timing (a refresh 6545 ms after
    its acquire left the shard unanswered). No Shem invocation runs in
    it. Ticket 157 has it failing on main too.
  - T32-20: its control refused a verdict (the setup's stop of the first
    runner took 21096 ms). The setup's submissions give no key. Ticket
    105.
  - C5: "an actor's open request of it" was `(not run)` where `(ran)` was
    expected. Holder's request of `hold` is an actor's call, never
    `keyed`. It had not reached the counter in the test's fixed 300 ms
    wait before the deploy, so the new definition refused it (the
    unchanged `NoSuchMethod` path, `ran: false`). Ticket 151.
- 2026-12-25 (closing): the matched Golem shared run of this branch merged
  with main a32a3c70 (`/Users/john/.tmp/t126-logs/golem-mine8.log`, kept
  in `/private/tmp/shem-golem-failed/2026-12-25T14-02-12-534Z-68221`),
  setup run for the record (its turn-cache gate fails on main too, ticket
  154), then `golem build` and the shared part, with Cluster's full suite
  looping in main's tree as load. GSK1 to GSK6, `outside-keys` with its
  seven mutants and the four `outside-retry` checks passed. Of the
  failures, the seven stream-paths `-long` checks, `golem-calls-list`,
  `golem-calls-ended` and `actor-fn-dispatch-stall` (where
  `router-checks` was stopped as hung) fail on main too
  (`golem-base7.log`). The rest passed on main's run and are traced off
  the same-key path. None of their requests gives a key (no
  `Idempotency-Key`, no `Shem-Key`), so `routerKeyOf` answers
  `given: false` and no `outside` mark is made:
  - pairtwo-2, pairtwo-3 and creation-under-load are one event: Golem
    took over 10 s to make three agents between 13:06 and 13:08 UTC, at
    load 12 to 16 (other agents' suites ran beside it). The senders'
    oplogs name them: the two ShemPairtwo agents not seen in time
    (10740 and 10352 ms), whose waiters answered Interrupt before their
    actor got its invoke, and ShemPmaker at 10018 ms, the check's
    longest. creation-under-load counts the whole run's creations.
  - end-parity: `NotStarted`, Golem not starting the function's agent in
    time.
  - router-openapi: one router fetch past its 30 s, at load 9 to 13.
  - rerun-turn-cut-once: its caller heard one run and the count was 1;
    only Golem's oplog had no interruption inside the 2 s cut.

  The past-retention GSK4, which timed out at 60 s in the run before
  (`golem-mine7.log`) when Golem took 12.3 s to make its router agent
  and the invoke reached the actor 51 s after the request, passed here.
  Tickets 140, 141 and 148 are absorbed into ticket 118 by decision 780.
