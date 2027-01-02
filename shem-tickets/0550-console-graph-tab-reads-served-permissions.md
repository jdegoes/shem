---
id: 550
title: "Console: the Graph tab reads the type's static graph from `GET /<actor>?permissions` (ticket 512)"
state: closed
kind: feature
area: [console, console-web, console-tui]
assignee: console-graph-permissions-550
created: 2027-01-01
updated: 2027-01-01
decisions: [1267]
resolution: fixed
closed_by: console-graph-permissions-550
---

## Problem

Ticket 207 drew the web Graph tab's static part through `LoadGraph`
(`src/core/actor-tabs.ts`), which answers `Unserved` with ticket 512
today. Ticket 512 landed on main 02d5ed261 (Shem b4c25c8).
`GET /<actor>?permissions` answers `{actor, functions, calls, creates,
core}`, each a sorted list of the names the implementation declares.
It is the static graph at the level of types, not keys or methods. It
answers 404 for an unknown type and 501 `{error, unsupported:
"permissions", instead}` from a router that does not host the type. It
wakes no actor (decision 1181, provisional).

## Expected

- `LoadGraph` asks `?permissions` through the core client and answers
  the four lists.
- The web Graph tab draws the static edges (functions, calls, creates,
  core), each labelled by its kind, next to the runtime neighbours it
  already has. An empty list says the type declares none of that kind.
- A 501 stays degraded, with Shem's words and its `instead`. An
  unknown type says so.
- The terminal's Graph tab (ticket 351) uses the same core reader when
  it is built. If 351 is not built when this lands, hand it the reader,
  and say so in 351's Log.

## Done when

- Fail-first:
  - a unit case over the reader against a stub that answers
    `?permissions` (all four kinds, one empty list, and a 501 with
    `instead`) fails on main, where the reader answers `Unserved`;
  - an integration case against a real type that declares permissions,
    if the sample apps have one, fails on main. If none has, say so in
    the Log, and the stub case stands alone.
- A web walk at 1280 and 760 draws the static edges beside the runtime
  neighbours, with layout-checks.ts holding.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The Shem guide, the website's CLI guide and DECISIONS say what
  the Graph tab now shows.

## Log

- 2027-01-01: filed by the console lead when ticket 512 landed (main
  02d5ed261), as the coordinator asked, in the shape of ticket 543.
- 2027-01-01: Shem 512 is closed on main 275a6822f, with Golem's live
  rows passing (main-18, via the coordinator). So the integration case
  runs against live Golem through the package's throwaway server, not
  only the stub. The stub stays, for the 501 and empty-list cases.
- 2027-01-01: fail-first, both through the runner.
  - Unit, `test/unit/graph-reader.test.ts`: the real client over a
    fetch that answers `?permissions` (all four kinds, an all-empty
    type, a 501 with `instead`, a 404). On main fe81f4c72, `--properties
    --changed origin/main --tiers "unit (full budgets),golem actor
    detail"` (pid 65799, exit 1): all 4 failed, the reader answering
    `{ _tag: 'Unserved', ticket: 512 }`. The run stopped at that tier,
    so the Golem case ran on its own next.
  - Live Golem, a case in `test/golem/actor-detail.test.ts` (the
    "golem actor detail" tier: a throwaway server of shem-golem's
    harness, its log kept). It reads shem-golem's `graphy`, whose
    graph has every kind, and compares the reader with the router's
    own `GET /graphy?permissions`. On main eec17f7a8, `--properties
    --changed origin/main --tiers "golem actor detail"` (pid 35885,
    exit 1): the route answered 200 with all four kinds non-empty, and
    the reader `{ _tag: 'Unserved', ticket: 512 }`.

  `evidence/ticket-550/fail-first-{unit,golem}.txt` and the server's
  log, `fail-first-golem-server.log.gz`. An earlier launch (pid
  64694) named no tier the run has (`unit` is `unit (full budgets)`
  under properties) and exited 2 before taking the lock.
- 2027-01-01: the sample apps. The shop's types (shem dev, the
  integration tier) declare no calls, creates, functions or core, so
  their graph is four empty lists. The integration case over shem dev
  (`test/integration/actor-tabs.test.ts`) checks the order's tab
  against shem dev's own `GET /order?permissions`: each kind labelled,
  and each empty one said declared none. A type whose graph has every
  kind is covered live on Golem (`graphy`) and in the web walk, whose
  played stub answers the cart's `?permissions` with three kinds and
  one empty.
- 2027-01-01: the fix (decision 1267). `ShemClient.permissions` reads
  the route, and `LoadGraph` answers it. `staticGraphOf` draws the
  four kinds, each labelled, or a note: Shem's words with `instead`
  for a 501 (gold), an unknown type or an older Shem (rose), or
  "reading" until it answers. The web Graph tab draws it in a card
  beside the neighbours' card. Nothing on the tab is degraded now.
  Ticket 351's terminal Graph tab isn't built, so its Log is handed
  the reader. Expected says a 501 "stays degraded". Here it stays in
  the static card as its gold note, in Shem's words with `instead`,
  rather than in the tab's list of what is missing. It is the only
  part that cannot be read, and the card is where it would be drawn.
- 2027-01-01: the runs, on main a1cfbc215 (with ticket 520), all
  through the runner.
  - `--changed origin/main` (pid 65291, exit 0): unit, integration
    (the shop's order over shem dev), web (the actor-tabs walk at 1280
    and 760, layout checks holding), tui and parity.
  - `--properties --changed origin/main` (pid 32616, exit 0): all
    eight tiers, the live Golem `graphy` case included.
  - The website's `npm test` passed: 42 pages, 0 broken links.

  `evidence/ticket-550/{changed,properties}.runner.txt` and the Golem
  server's log, `properties-golem-server.log.gz`. Closed.
