---
id: 543
title: "Console: the Modes tab reads the type's modes from `GET /<actor>?modes` (ticket 511)"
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

Ticket 207 drew the web Modes tab's type part through `LoadModes`
(`src/core/actor-tabs.ts`), which answers `Unserved` with ticket 511
today. Ticket 511 landed on main b426de604 (Shem 428b10b).
`GET /<actor>?modes` is served behind the inspection gate. It answers
`{actor, modes: [{name, kind: data|call|machine, target?, next?,
modes: [...]}]}`, nested and in declared order. `next` appears only
where a `next` rule states it. It answers `[]` for a type with no
modes, 404 for an unknown type, and 501 `{error, unsupported: "modes",
instead}` from a router whose provider does not host the type. It wakes
no actor. The CLI is `shem modes <actor> [--json]` (decisions 1094 and
1095, provisional).

## Expected

- `LoadModes` asks `?modes` through the core client and answers the
  type's modes, nested, in declared order, with each `next`.
- The web Modes tab draws them: the modes and their kinds, the
  transitions a `next` states, and the actor's current mode marked
  among them. A `[]` answer says the type declares no modes.
- A 501 stays degraded, with Shem's words and its `instead`. An
  unknown type says so.
- The terminal's Modes tab (ticket 351) uses the same core reader when
  it is built. If 351 is not built when this lands, hand it the reader,
  and say so in 351's Log.

## Done when

- Fail-first:
  - a unit case over the reader against a stub that answers `?modes`
    (nested modes, one `next`, `[]`, and a 501 with `instead`) fails on
    main, where the reader answers `Unserved`;
  - an integration case against a real type with modes, if the sample
    apps have one, fails on main. If none has modes, say so in the Log,
    and the stub case stands alone.
- A web walk at 1280 and 760 draws the modes and transitions, with
  layout-checks.ts holding.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The Shem guide, the website's CLI guide and DECISIONS say what the
  Modes tab now shows.

## Log

- 2027-01-01: filed by the console lead when ticket 511 landed (main
  b426de604), as the coordinator asked. It unblocks 207's use cases 24
  and 25.
- 2027-01-01: Shem 511 is on main but stays open until its Cluster
  properties pass (main-18, via the coordinator). So a case must cover
  the "not served" path on Cluster (the 501 with its `instead`), beside
  the served one.
- 2027-01-01: correction to the entry above. Shem 511 is closed on main
  0e6b9e136 (main-18, via the coordinator): `?modes` and `shem modes`
  are served on every provider, Cluster included. So the integration
  cases test the served path on Golem and on Cluster, each through its
  package's harness. "Not served" is now only a 501 from a server that
  does not serve `?modes`, a stub case, no longer Cluster's.
