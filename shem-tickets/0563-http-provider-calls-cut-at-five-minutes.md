---
id: 563
title: "Http.provider: a call that takes over five minutes to answer fails in Node"
state: closed
kind: bug
area: [shem, http]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [1185, 1187]
resolution: fixed
closed_by: agent-a19f
---

## Problem

`Http.provider(url)` sends with `options.fetch ?? fetch` (`Http.ts`).
In Node the global `fetch` is undici's, whose defaults end an answer
whose headers take 300 s (`headersTimeout`), and a body silent for
300 s (`bodyTimeout`).

So, by reading, in a Node client of a Shem server:

- an awaited call whose method takes over five minutes (a long agent
  turn, a slow tool) fails;
- a receiving call's stream, or an attach, that is silent for five
  minutes is ended.

The limit itself is measured: an awaited `fetch` whose answer never
starts failed after 301.3 s with `UND_ERR_HEADERS_TIMEOUT`, and a
silent ndjson body after 301.3 s with `UND_ERR_BODY_TIMEOUT`, under Node
v26.0.0 (`code/shem-console/evidence/ticket-559/`). It is not measured
through `Http.provider` itself.

## Expected

An `Http.provider` call waits as long as its caller's own bounds say (an
Effect timeout, interruption). The default `fetch` has no limit of its
own on the answer's headers or between a stream's lines. A `fetch`
given in `options` is used as given.

## Done when

- Fail-first, on main: through `Http.provider`, an awaited call whose
  answer starts late, and a receiving call whose stream is silent,
  outlive undici's limits. The limits are shortened through a seam, or
  the cases wait the real 300 s in the properties tier only. Each fails
  on main.
- Both pass after the fix. A caller's timeout and interruption still end
  the call, and a closed connection is still `Unavailable`.
- The Shem guide and the website's HTTP page say how long a call waits.

## Log

- 2027-01-01: filed by the console lead from ticket 559's check of Shem's
  other Node readers, at the coordinator's request. It is routed to
  main-18 through the coordinator.
- 2027-01-01: closed (agent-a19f). `Http.provider`'s default transport
  is `longFetch` (`Http.ts`), ticket 564's shared dispatcher with no
  header or body limit in Node (decision 1185). A `fetch` given in the
  options is used as given. The checks are in `test/long-fetch.ts`,
  with undici's global limits shortened to 300 ms in the client's
  process:
  - LF8: a call whose answer starts 2500 ms late gets its result.
  - LF9: a streaming call silent for 2500 ms between its elements
    hears both, then its end.
  - LF10: an `Effect.timeout` still ends a call, and a connection
    closed unanswered is still `Unavailable`.

  Fail-first, with the default on plain `fetch` as on main: the mutant
  `provider-plain-fetch` fails LF8. A one-off run of LF9 fails it:
  `Http.provider, a stream silent 2500 ms: TypeError: terminated`,
  kept at
  `/Users/john/.tmp/agent-a19-logs/evidence/563-lf9-on-main-provider.txt`.
  The guide and the website's HTTP page say how long a call waits.

  Cloudflare's files found that the Worker bundle, which takes
  `Http.ts` in, refused `internal/fetch.ts`'s dynamic `import` of
  undici (miniflare's `ERR_MODULE_DYNAMIC_SPEC`: its name is not a
  literal). `longFetch` now loads undici through Node's own `require`
  (`process.getBuiltinModule("node:module").createRequire`), so the
  module holds no import of it, and a runtime other than Node sends
  with plain `fetch`.
- 2027-01-01: reshaped at the coordinator's and docs-0e's direction
  (decision 1187, provisional); it replaces the two paragraphs above.
  `Http.provider` runs in Workers, browsers and Golem's QuickJS too, so
  its default stays the runtime's own `fetch`. A Node program passes
  `longFetch` from the new entry `shem/node`:
  `Http.provider(url, { fetch: longFetch })`. `internal/fetch.ts` now
  imports the npm package undici (core's dependency `^8.14.1`, not
  Node's bundled copy, 8.0.2 in Node 26) statically, with no runtime
  detection and no swallowed error. Only the CLI, `shem dev` and
  `shem/node` import it. Node's global `fetch` honours that package's
  `Agent` as its `dispatcher` (562's check).

  Which transport each runtime gets, and why:
  - Node: `longFetch` in the CLI, in `shem dev` and wherever a program
    passes it. Node's own `fetch` cuts at 300 s on headers and on a
    silent body.
  - Cloudflare Workers: their own `fetch`, which has no cut of that
    kind and no undici.
  - Browsers: their own `fetch`, likewise.
  - Golem's QuickJS: its own `fetch`, likewise.
  - Bun: `longFetch` in the CLI, but Bun's `fetch` ignores the
    dispatcher and cuts a silent body at 300 s. Ticket 581 gives it
    `timeout: false`.

  The checks:
  - LF8 to LF10 now give `Http.provider` `shem/node`'s `longFetch`. The
    mutant `node-entry-plain-fetch` fails LF8.
  - shem-cloudflare's `test/no-undici.mjs` checks that no non-Node
    graph names undici:
    - NU1: the Worker's bundle.
    - NU2: `shem`'s entry bundled with esbuild for a Worker (neutral,
      `workerd` and `worker`) and for a browser.
    - NU3, the control: `shem/node` bundled for Node does name undici.
  - Fail-first: NU2's search on this ticket's first form (b5a93ad57)
    finds undici in both bundles, kept at
    `/Users/john/.tmp/agent-a19-logs/evidence/563-nu2-before.txt`.
