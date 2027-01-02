---
id: 572
title: "Console tests: the walks load fresh probe pages for every key, and time out on Intel (reach, actors-list)"
state: open
kind: bug
area: [console, web, tests, ci]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

reach.walk's case "Actors, then an actor by Enter, back by Escape, Events
and one type's actors by the palette" timed out at its 120 s bound on
the macos-15-intel properties-firefox job twice: in CI run 53176609175
(Shem 938d2ec) and in run 53210128615 (Shem 9f88fce). Its `failed.png`
in the second run shows the Connections screen, with nothing wrong on
it.

The walk's trace from the second run (the `walks-properties-firefox-
macos-15-intel` artifact) was left as `.pending-trace.zip`, not moved
into the case's folder. It covers 112 s and 873 calls:

| Call | Count | Total |
| --- | --- | --- |
| `newPage` | 51 | 37.8 s |
| `evaluateExpression` | 257 | 31.0 s |
| `goto` | 44 | 25.6 s |
| `queryCount` | 416 | 5.4 s |
| `keyboardPress` | 51 | 1.3 s |

So each of the 51 keys opened a fresh page and loaded it, for
`state()`'s dead-control probe. That's about 63 s, the most of any
part, at roughly 1.2 s a page on that runner. The keys themselves took
1.3 s.

Ticket 549's cost commit (main, after 62f520677) remembers controls a
fresh load doesn't draw, keyed on the load. Whether that reduces
reach.walk's probe pages isn't measured (549's Log).

## Expected

A walk probes with a fresh load only when what a load would draw may
have changed. The number of probe pages per case is bounded, and the
bound is asserted, as 549's fail-first does for the dialog.

## Plan for step 2

If the counts stay high with 549's cache, this is the candidate, set by
the coordinator. A control's reachability from a fresh load changes
only when the set of controls drawn changes, or when something the
load depends on changes. So the whole probe is keyed on a fingerprint
of the drawn controls (their names and roles) plus 549's load key, and
it's skipped when neither has changed. A `j` or `k` move within a list
changes neither, which could take the probes from one per key to one
per screen. Planted cases keep showing that a newly drawn dead
control is still caught, and so is one that a changed load key makes
dead.

## Done when

- Measured first, on main with 549's cost commit: the probe pages per
  case of reach.walk and actors-list.walk, on Chromium, Firefox and
  WebKit, in the Log.
- If they are still about one per key, a fail-first asserts a bound on
  probe pages for a walk that moves between screens without writing
  (for example, at most one per distinct load key). It fails on main,
  and the fix brings it under the bound. The dead-control plants in
  walk.walk.ts still fail their walks.
- A case timeout leaves its trace in the case's folder, not as
  `.pending-trace.zip` (549's diagnostics). There's a plant for it.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from the trace of run
  53210128615. Main's 549 Log entry said this timeout was the per-key
  cost that 549's commit bounds. That was a guess, and 549's author
  noted it isn't measured. This ticket owns it now.
- 2027-01-02: a second walk with the same cost, added by the console
  lead. CI run 53220675998 (Shem 3fc11ec, main 5aac9cf7c, before 549's
  cache at cdcbc0e88), macos-15-intel properties-webkit: actors-list
  walk's "filter, sort, mark, save a view, open it from the sidebar,
  copy its link" timed out at its 240 s bound. It took 129.7 s in run
  53197505276 and 91.2 s in run 53210128615 on the same runner. Its
  trace (the `walks-properties-webkit-macos-15-intel` artifact, in the
  case's folder) covers 239.4 s: 18 keys (1.5 s), 68 `newPage`
  (74.3 s), 67 `goto` (50.2 s) and 210 `evaluateExpression` (66.9 s).
  That's about four probe pages per key, at roughly 1.8 s each on
  that runner. So this ticket covers every walk's probe pages, not
  only reach.walk's, and its measurement step counts both walks.
- 2027-01-02: the "Plan for step 2" was added by the console lead from
  the coordinator's suggestion.
