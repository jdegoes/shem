---
id: 25
title: "Through Http.provider an actor's triggerAt waits in the caller"
state: closed
kind: bug
area: [core, http, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-11
decisions: [391, 405]
resolution: fixed
closed_by: 94b38f1
---

## Problem

Through `Http.provider`, an actor method's `triggerAt` sleeps in the
caller's process until the time, then sends the call
(`code/shem/src/shem/Http.ts`). If the caller stops before then, the
call is lost. On every provider used directly, and since decision 405
for a function's `triggerAt` over HTTP, the server keeps a triggered
call until it has run.

## Expected

An actor's `triggerAt` through `Http.provider` is kept by the server:
the caller may stop at once and the call still runs once, with its key,
at its time.

## Plan

Add a route for a triggered actor call (for example the method's route
with `Prefer: respond-async` and a `Trigger-At` header, as functions
use), served by `Http.handler` through its provider's own `triggerAt`,
and by Cluster's runners, the Cloudflare Worker and Golem's router;
have `Http.provider` send it.

## Done when

A test triggers an actor call through `Http.provider`, stops the client,
and sees the server run it once with its key at its time, on every
server.

## Log

- 2026-12-10: opened while fixing ticket 21 (decision 405), which keeps
  a function's `triggerAt` on the server but not an actor's.
- 2026-12-10: fixed behind `Http.handler` and Effect Cluster's runners.
  The route is `POST /<actor>/<key>/<method>` with
  `Prefer: respond-async` and a `Trigger-At` header (an RFC 3339 time),
  the body the argument and `Idempotency-Key` the key. `Http.handler`
  hands it to its provider's own actor `triggerAt` (`trigger` with that
  time), which keeps it until it has run, and answers 202 once kept (400
  for a time that is none, an argument that does not decode, or a method
  that streams or receives); without `Trigger-At`,
  `Prefer: respond-async` still sends the call now. `Http.provider`'s
  `trigger` with a time sends it and awaits the 202 (a method that
  streams or receives, reachable only untyped, still waits in the
  caller's process, since every server refuses it). A Cluster runner's
  port runs `Http.handler`, so it serves the route through the cluster
  provider's durable `trigger`; no Cluster code changed. Tests, failing
  before and passing after: `code/shem/test/http-actor-trigger-at.ts`
  (memory with the caller gone at once; a SQLite server restarted before
  the time; the route by hand) and `code/shem-cluster/test/ticket25.ts`
  (a real runner: the caller gone; the runner restarted before the
  time). The Cloudflare Worker also runs `Http.handler` (over its own
  provider, whose `trigger` with a time is a timer in the actor's
  object), so it answers the route too: a by-hand Miniflare check (202,
  400 for `Trigger-At: soon`, the call run after its time and not
  before) passed, but no Cloudflare test is committed yet. Remains: a
  committed Miniflare test for the Worker (the caller gone; the object
  evicted before the time), and Golem's router, which reads neither
  `Prefer` nor `Trigger-At` on a method's route: it runs such a call at
  once and answers 200, so `Http.provider`'s `triggerAt` to it now fails
  with a defect after the call has run early. It must keep the call as
  the Golem provider's own `trigger` with a time does (a Golem scheduled
  invocation at that time, with the key from `Idempotency-Key`), answer
  202 once scheduled, and 400 for a time that is none, an argument that
  does not decode, or a method that streams or receives.
- 2026-12-10: the Cloudflare Worker's part is tested and holds; no
  Cloudflare code changed. With this ticket's `Http.handler` change, the
  Worker answers `POST /<actor>/<key>/<method>` with
  `Prefer: respond-async` and `Trigger-At` through its own provider,
  whose `trigger` with a time is a timer in the actor's object (decision
  403). The committed Miniflare test is
  `code/shem-cloudflare/test/ticket25-actor-trigger-at.mjs`, in
  `npm test`. It sends the route by hand, curl-style: 202 once kept, and
  400 for `Trigger-At: soon`, a streaming method and an argument that
  does not decode, none of which runs (T25-CF1). With the caller gone at
  once and the actor's object evicted before the time, the call runs
  exactly once, at or after its time, with the key `Idempotency-Key`
  gave, seen through the key its function request derives, compared with
  a control call's (T25-CF2). It also does so when the runtime restarts
  before the time and nothing but the alarm wakes the object (T25-CF3).
  Against `Http.handler` from before this ticket, which read `Trigger-At`
  only on `/fn/`, all three fail: the call runs at once. Remains: Golem's
  router, as written above.
- 2026-12-10: Golem's router part fixed. `POST /shem/<actor>/<key>/<method>`
  with `Prefer: respond-async` and a `Trigger-At` time is the method's
  `triggerAt`: a Golem scheduled `deliver` of the actor's agent at that
  time (an invoke answered to no one, keyed by `Idempotency-Key`), kept
  by Golem until it runs, so the caller and the router's agent may go at
  once; 202 once scheduled; 400 for a time that is none, an argument
  that does not decode, or a method that streams or receives; 404 for an
  id never created. With `Prefer: respond-async` alone the router now
  sends the call and answers 202 (before, it read neither header: it ran
  the call at once and answered at its end). Tests, failing before and
  passing after: `code/shem-golem/scripts/http-trigger-at.mjs`'s
  `router-actor-trigger-at` (runs once at its time, the function it
  calls seeing the key derived from `Idempotency-Key`) and
  `router-actor-trigger-at-routes`. They send the route by hand: in this
  branch `Http.provider` still sleeps in the caller; once it sends the
  route, its `triggerAt` reaches this one.
- 2026-12-10: closed: done on every server through `Http.provider` with
  the caller gone. `Http.provider`'s actor `triggerAt` now sends the
  route and awaits the 202 (merged from the core change). Tests through
  `Http.provider`: memory and SQLite, `code/shem/test/http-actor-trigger-at.ts`;
  Cluster, `code/shem-cluster/test/ticket25.ts`; Cloudflare,
  `code/shem-cloudflare/test/ticket25-actor-trigger-at.mjs`'s new
  T25-CF4 (`Actor.client(A).m.triggerAt` through `Http.provider` over
  Miniflare, its fetch refusing once the call returns: run exactly once,
  at or after its time, with its key; CF1 to CF3 sent the route by
  hand); Golem, `code/shem-golem/scripts/http-trigger-at.mjs`'s new
  `router-actor-trigger-at-provider` (from a child process that exits
  once the 202 is in: Golem runs it once, at or after its time, the
  function it calls seeing the key derived from `Idempotency-Key`). With
  the client's copy of `Http.provider` reverted to sleeping in the
  caller (its `trigger` sending the route for no method), both new
  checks fail: CF4 "not run once with its key: []", Golem's "it did not
  run, after 27105 ms"; restored, both pass.
- 2026-12-11: Golem's router keeps the respond-async protocol as
  `Http.handler` does: every 202 answering `Prefer: respond-async`
  carries `Preference-Applied: respond-async`, and, for a request with
  `Trigger-At`, `Trigger-At` with the time kept (`toISOString`). It reads
  `Trigger-At` as strict RFC 3339 (a date-time with `T`, `t` or a space,
  seconds, an optional fraction, `Z`, `z` or `±hh:mm`, a real date), with
  its own parser until `shem` exports the shared one, and refuses a time
  that is none before it looks up the actor type or method (an unknown
  method with `Trigger-At: soon` was 404 on Golem, 400 elsewhere). Test,
  failing before (`Trigger-At: 1` was kept, 202) and passing after:
  `code/shem-golem/scripts/http-trigger-at.mjs`'s
  `router-trigger-at-protocol` (`1`, `Dec 24 2026`,
  `2026-02-30T00:00:00Z` and four other malformed times 400 on a
  function's route and an actor method's; four spellings of a time 202
  with both headers; respond-async alone 202 without `Trigger-At`; an
  unknown method, actor type or function with `Trigger-At: soon` 400).

- 2026-12-11: Golem's router follows the rule every server now follows
  (the core's F12, b53b5e9): on any POST, a `Trigger-At` that is not an
  RFC 3339 date-time (now also one outside the years 0000 to 9999) is
  400 first, before the path is decoded or anything is looked up,
  whatever the path; a valid one is read only on
  `POST /<actor>/<key>/<method>` and `POST /fn/<name>` and ignored
  elsewhere, and a creation with one still creates. Before, the router
  checked it only on three-segment paths and functions, so `/nosuch`, a
  receipts route or an over-long path with `Trigger-At: soon` was 404.
  `router-trigger-at-protocol` in `scripts/http-trigger-at.mjs` now
  checks those three paths and a creation, with a bad and an
  out-of-range time (400) and a valid one (answered as without it).
