---
id: 637
title: "Golem: Node code sends long requests with plain fetch, so undici's 300 s limit is a hidden bound below the one the code states"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-459
created: 2027-01-02
updated: 2027-01-02
decisions: [1428]
resolution: null
closed_by: null
---

## Problem

Node's global `fetch` is undici's. Its default dispatcher ends an
answer whose headers take 300 s (`UND_ERR_HEADERS_TIMEOUT`, "fetch
failed") and a body silent for 300 s. Core's `longFetch` (`shem/node`,
`code/shem/src/shem/internal/fetch.ts`, tickets 562 to 564) sends with
neither limit. A request sent with plain `fetch` whose stated bound is
its caller's signal, or a clock bound past 300 s, is cut at 300 s
instead.

Ticket 544 met it. Its fix took the clock bound off the deploy move's
listing pages, but they still went through plain `fetch`. In the live
deploy part at 248a39e10 (2027-01-02, 05:06 to 05:40), page 1 of the
listing failed with "fetch failed" about 300 s after the pools were
there. 544 moves `deploy.mjs`'s REST calls that carry their caller's
signal to `longFetch`. The rest are out of 544's scope.

Found by a sweep of main at 2dcca816f, on the coordinator's direction.
`src/` is left out, as it runs in Golem's QuickJS, whose `fetch` is not
undici.

In the code a user runs:

- `deploy.mjs` line 1018, the deploy's load proxy. Each forwarded
  request is bounded by `LOAD_BOUND` (10 minutes), but sent with plain
  `fetch`, so undici cuts a load whose answer takes 300 s.
- `scripts/run-agents.mjs` line 74, the run's listing of agents. Its
  page is sent with no wall bound ("the page is judged by the caller's
  deadline for silence", decision 1085) through plain `fetch`, so
  undici's 300 s is its bound.

In the checks (`scripts/`), calls whose stated bound reaches 300 s or
more:

- `beat-cost.mjs` lines 45 and 151: `AbortSignal.timeout(MILLIS +
  300_000)`, 360 s.
- `receipt-retention.mjs` line 300: `ownSignal(300_000, ...)`, the
  same as undici's.

The sweep also found 53 calls in `scripts/` that carry a signal whose
length it did not work out: 14 with a controller's signal, and 39 with
a bound made of constants or expressions (for example `await-watch.mjs` line 119,
`deploy-check.mjs` line 378, `input-bound.mjs` line 248, and
`watch-new-call.mjs` line 72). Unverified: whether any of them can
wait 300 s.

## Expected

A request whose bound is its caller's, or longer than 300 s, is sent
through `longFetch`, as core's are. Its stated bound is then the only
one.

## To do

- Move `deploy.mjs`'s load proxy and `run-agents.mjs`'s listing to
  `longFetch`, each with a check that stands in for undici's limit (as
  544's DL15 does) and a mutant that sends with plain `fetch`.
- Go through the checks' calls listed above, and the unresolved ones,
  and move to `longFetch` any that can wait 300 s.

## Done (2027-01-02): the code a user runs

- `deploy.mjs`'s load proxy is its own module, `scripts/load-proxy.mjs`
  (shipped in the package's `files`), which sends each call on through
  `longFetch`, bounded by `LOAD_BOUND` alone. deploy.mjs gives it its
  target, its bound, and the preload it holds a deployment's call for.
  `scripts/load-proxy-check.mjs --mutants` checks it: an answer whose
  headers, or whose body, are held past a 500 ms stand-in for undici's
  limit comes through whole; a call never answered is cut at the
  proxy's own bound; a deployment's call is held and refused as before.
  Mutants `plain-fetch` (fails exactly held-headers and held-body) and
  `unbounded` (fails exactly own-bound).
- `scripts/run-agents.mjs`'s listing sends each page through
  `longFetch`. `scripts/run-agents-check.mjs`'s new `undici-limit` case
  lists a page under the stand-in; its mutant `plain-fetch` fails it
  alone.
- Both judge by order, not by a timer (decision 1426): a held answer is
  released only once a probe, a plain `fetch` sent under the same limit
  after the held request, has been cut. The held request's limit
  started first, so a plain `fetch` of it is cut first. A probe not cut
  in undici's words gives no verdict. Both checks, mutants included,
  passed with the process stopped 200 ms of every 202 (evidence in
  `code/shem-golem/evidence/ticket-637/`).

The ticket stays open for the checks' calls listed above and the
unresolved ones: under decision 1426, each is fixed as its own small
change when it first fails.

## Log

- 2027-01-02: filed by agent-a19f, from ticket 544's live deploy part,
  on the coordinator's direction: listed, not fixed, in 544.
- 2027-01-02: agent-459: the load proxy and the run's listing moved to
  `longFetch`, each with a check and mutants; the checks' calls stay
  listed (decision 1426).
- 2027-01-02: decision 1428 (the coordinator's): Golem's Node code
  sends through `longFetch` always, called directly, a call's bound its
  signal.
