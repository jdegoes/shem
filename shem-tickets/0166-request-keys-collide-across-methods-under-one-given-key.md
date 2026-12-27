---
id: 166
title: "Two methods invoked with one given key derive the same request keys, so a callee answers the second as a duplicate"
state: closed
kind: bug
area: [core]
assignee: unassigned
created: 2026-12-26
updated: 2026-12-26
decisions: [813]
resolution: fixed
closed_by: decision 813
---

## Problem

A key its caller gives is one per (actor, method, key) (decision 714),
so the same key on two methods of one actor is two calls, each run.
A request an invocation makes derives its key from the invocation's
key and how many requests it made before:
`derive(ikey, "request", n)` (`shem/src/shem/internal/host.ts`,
`keyFor`, about line 582). The method is not part of it.

So two invocations of different methods of one actor, both under a
given key `K`, derive the same key for their first request, and both
requests carry the same `scope` (the calling actor). When both requests
go to the same callee, the callee's table (decision 780) holds them by
(method, key, scope), or by (key, scope) for a function (decision 811).
It answers the second request with the first's kept end, or attaches it
to the first while it runs. The second request never runs, and gets an
answer computed for another argument.

Found by ticket 118's F1 agent while writing the function table
(2026-12-26), and read in the code.

## Checks

- One actor with methods `a` and `b`, each calling the same function
  (and, separately, the same actor method) once with its own argument.
  Invoke `a` and `b` with one given key. Both requests run, and each
  invocation hears its own answer. Run on memory, SQLite and
  `TestRuntime`, then on every provider.
- A mutant that drops the method from the derivation again fails the
  check.

## Notes

- The handle already includes the request's path, so handles differ.
  Only the key collides.
- A pending request keeps its key in the caller's snapshot
  (`Outgoing.key`), so changing the derivation does not change a
  resend's key. Whether a replay of an invocation that began before the
  change derives the old key needs checking per provider, without
  migration code.

## Log

- 2026-12-26 (decision 813): checked first, on main f844f4b3.
  `test/request-keys-methods.ts` RK1 (one-turn methods) and RK2
  (multi-turn methods) failed there: the callee answered `= 1` to both
  methods' requests, the second never run. The key now derives from the
  invocation's method too (`host.ts`, `keyFor`), and both pass.
  Memory, SQLite and every provider host their actors through
  `ActorHost`, so the fix reaches them all. `TestRuntime` derives a
  request's key from the turn's place in its log, which differs for two
  invocations, so it had no collision.
- 2026-12-26: the landing's verdict failed `properties/policy`'s key
  spellings (15 of 60 cases, every sendable key on an actor request): the
  property still expected the old `derive(key, "request", 0)`. It passes
  on main 429a6c18, fails on this branch, and passes with the expected
  key `derive(key, "go", "request", 0)` (the method invoked). Golem's
  `scripts/http-trigger-at.mjs` held the same old key for `marker.mark`
  in three checks and is updated too, as is a comment in `src/app.ts`.
