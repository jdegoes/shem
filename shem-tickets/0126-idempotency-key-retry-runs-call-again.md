---
id: 126
title: "A retry with a cut call's idempotency key runs the call again on most providers, so restart's advice can double an effect"
state: open
kind: bug
area: [core, provider-cloudflare, provider-cluster, provider-golem, docs]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [708]
resolution: null
closed_by: null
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
