---
id: 21
title: "Through Http.provider a function's triggerAt runs in the caller's process"
state: closed
kind: bug
area: [http, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 397, 402, 405, 406]
resolution: fixed
closed_by: 94b38f1
---

## Problem

`Http.provider` has no `triggerFunction`, so `Fn.client(F).triggerAt`
through it falls back to a fiber sleeping in the caller's process: a
restart before its time loses the call. Every provider now keeps it
(decisions 397, 400, 401, 402), so this is a difference.

## Expected

Through `Http.provider`, a function's `triggerAt` is kept by the server
until the call has ended, as on the server's own provider.

## Plan

Add a route to `Http.handler` (for example `POST /fn/<name>/at`, with
the time, the argument and the key) that hands the call to the server
provider's `triggerFunction`; have `Http.provider` offer
`triggerFunction` through it; serve it on every router.

## Done when

A test triggers a call through `Http.provider`, stops the client, and
sees the server run it once with its key at its time, on every server.

## Log

- 2026-12-10: fixed behind `Http.handler` and Effect Cluster's runners.
  The route is `POST /fn/<name>` with `Prefer: respond-async` and a
  `Trigger-At` header (an RFC 3339 time; with `Prefer: respond-async`
  alone, now), the body the argument and `Idempotency-Key` the key, as on
  every other route; not `/fn/<name>/at`, which an actor named `fn` with a
  method `at` already owns. `Http.handler` hands it to its provider's
  `triggerFunction` with the implementation it serves and answers 202
  once kept (400 for a time that is none, an argument that does not
  decode, or a function that streams or receives); `Http.provider` offers
  `triggerFunction` through it. A Cluster runner's port served actors
  only (every `/fn/` route was 404, though the guide said functions were
  served); it now serves every function its `functions` Layer
  implements. Tests, failing before and passing after:
  `code/shem/test/http-trigger-at.ts` (the caller gone at once; a SQLite
  server restarted before the time; the route by hand) and
  `code/shem-cluster/test/ticket21.ts` (a real runner: the caller gone; the
  runner restarted before the time). Remains: the Cloudflare Worker runs
  `Http.handler` over a provider of its own that has no functions (its
  handler is made from the actors' definitions, its `call` refuses), so
  it serves no `/fn/` route at all, nor this one: serving them needs a
  function object the Worker can call and keep triggered calls in, which
  is ticket 17's ground (the session changing `shem-cloudflare.ts`'s
  function objects). And Golem's router serves no function routes
  (ticket 18); once it does, it must answer `POST /fn/<name>` with
  `Trigger-At` (or `Prefer: respond-async`) by keeping the call as Golem's
  `triggerFunction` does (a Golem scheduled invocation of a new function
  worker agent at that time, run with the key from `Idempotency-Key`,
  through the implementation the router's component has), answering 202
  once it is scheduled, 400 for a time that is none, an argument that does
  not decode, or a function that streams or receives.
- 2026-12-10: the Cloudflare Worker's part fixed (with ticket 23). Its
  provider now offers `triggerFunction`: `POST /fn/<name>` with
  `Prefer: respond-async` and `Trigger-At` (or `Prefer: respond-async`
  alone, now) hands the call, with the key from `Idempotency-Key`, to a
  function object of its own (a new `/fntrigger` endpoint), which keeps
  it in its storage with its alarm as decision 402 keeps a function's
  `triggerAt` made there, and runs it at its time through the
  implementation built there under its name; 202 once kept, 400 for a
  time that is none, an argument that does not decode or a function
  that streams or receives (`Http.handler`'s own checks). Test, failing
  before and passing after: `code/shem-cloudflare/test/ticket23-functions.mjs`
  (T21-CF1 through `Http.provider`, the caller gone: run once, with its
  key, at its time; CF2 the route by hand; CF3 due after a restart of
  the runtime: run once, with its key). Remains: Golem's router, as
  written above.
- 2026-12-10: fixed on Golem's router. `POST /shem/fn/<name>` with
  `Prefer: respond-async` (and a `Trigger-At` time, else now) is kept as
  Golem's `triggerFunction` keeps a call: a scheduled `run` (or, with no
  time, a trigger) of a new `ShemFunction` worker agent, marked
  `triggered`, which runs the implementation the component serves with
  the `Idempotency-Key`; 202 once scheduled; 400 for a time that is
  none, an argument that does not decode, or a function that streams or
  receives. Before, the router read neither header: it ran the call at
  once and answered 200 at its end. Tests, failing before and passing
  after: `code/shem-golem/scripts/http-trigger-at.mjs`'s
  `router-fn-trigger-at` (`Fn.client(F).triggerAt` through
  `Http.provider` from a child process that then ends: Golem runs it
  once, with its key, at its time, in a worker agent) and
  `router-fn-trigger-at-routes` (the refusals, which run nothing, and
  `Prefer: respond-async` alone, run now once with its key). Remains:
  the Cloudflare Worker, which serves no function routes (ticket 23).
- 2026-12-10: closed: the Done-when holds on every server, each through
  `Http.provider` with the caller gone, run once with its key at its
  time: memory and SQLite, `code/shem/test/http-trigger-at.ts`; Cluster,
  `code/shem-cluster/test/ticket21.ts`; Cloudflare,
  `code/shem-cloudflare/test/ticket23-functions.mjs`'s T21-CF1; Golem,
  `code/shem-golem/scripts/http-trigger-at.mjs`'s `router-fn-trigger-at`
  (from a child process that exits once the 202 is in). The Golem entry
  above says the Worker remained; the Cloudflare entry before it fixed
  that.
