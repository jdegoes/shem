---
id: 550
title: "Console: the Graph tab reads the type's static graph from `GET /<actor>?permissions` (ticket 512)"
state: open
kind: feature
area: [console, console-web, console-tui]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
