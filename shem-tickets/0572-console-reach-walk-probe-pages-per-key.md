---
id: 572
title: "Console tests: the walks load fresh probe pages for every key, and time out on Intel (reach, actors-list)"
state: closed
kind: bug
area: [console, web, tests, ci]
assignee: console agent (console-probes-572)
created: 2027-01-02
updated: 2027-01-02
decisions: [1294]
resolution: fixed
closed_by: console-probes-572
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
- 2027-01-02: step 1, measured by the console agent on main 7e825fa1b,
  which has 549's cache. walk.ts's `close` now prints `[walk] probe
  pages N, keys M` for each case, and appends it to
  `$SHEM_CONSOLE_WALK_PROBES` when that's set, since vitest keeps a
  passed case's log quiet. Each browser ran through the runner and
  exited 0: `--tiers web`, `--properties --tiers "web on Firefox"` and
  `--properties --tiers "web on WebKit"`, with 97 cases each. The
  counts are identical on all three: 2490 probe pages for 325 keys of
  `walk.press`. reach.walk's case loads 43 pages for 12 keys, and
  actors-list's "filter, sort, mark, save a view…" loads 56 for 10.
  Even a case of one key loads 21. One more Chromium run, with
  counters, split the 2490: 2207 controls proven live, 282 not
  reached (one load each, just to find a control missing) and 1
  dead. So the cost is a page and a load per unproven control, not
  per key. The Plan's fingerprint skip would barely help, since `j`
  and `k` already probe nothing.
- 2027-01-02: the fix, approved by the console lead. One probe page
  for the whole walk, with each probe a `goto` on it, not a new page.
  One load for each `state()` read marks every control that load
  doesn't draw as not reached, with no load of its own. Each drawn
  control is clicked in a load of its own. Reusing the page after a
  control that did nothing was dropped: it would save 1 page in 2490,
  and a click that changes only a script's variable can't be
  fingerprinted. The probe page is one tab, so sessionStorage and
  `window.name` are cleared before each load, and no probe uses the
  browser's back. The page goes to about:blank between reads. An
  option left out, measured: sharing proven controls across cases.
  It would cut most of the 2207 live proofs, about 23 per case, but
  it's unsafe across plants and initScripts.
- 2027-01-02: two designs failed on Chromium before the one that
  landed (`--tiers web`).
  - One probe page for the whole walk, left at about:blank between
    reads. In fix-web2, 11 cases failed with `page.goto: Navigation to
    "…?connection=local" is interrupted by another navigation to
    "…?connection=golem"`, and likewise to stub, empty, garbled and
    lacking. The cause was a live click's late `location` assign, a
    connection switch, made after the 400 ms that proved it live.
  - The same page, going to about:blank before each load. In fix-web3,
    10 cases failed, with the load cut by `"about:blank"` itself: the
    harness's own blank navigation was still under way when the load
    began.
- 2027-01-02: what landed (decision 1294). One probe page for each
  read that probes, closed after it. One load per control that the
  read's first load draws. `quiet` after every click, so a
  fetch-driven navigation has already begun before the next load.
  sessionStorage and `window.name` are cleared before each load, and
  there's no retry. A timer that navigates later than `quiet` would
  cut the next load and fail the walk loudly, with the navigation
  named.
- 2027-01-02: before and after, on main 9b5c743d6, both on Chromium,
  through the runner (`--changed origin/main --tiers web`, exit 0
  each). Before is main's walk.ts with the counting line only. Totals
  over the tier's cases: 2598 probe loads, 2598 pages and 770 s of
  walk time before; 2448 loads, 275 pages and 539 s after. After also
  has 572's new walk.walk.ts cases. The tier took 158.5 s before and
  129.5 s after.

  | Walk | Loads | Pages | Walk time |
  | --- | --- | --- | --- |
  | reach | 43 → 43 | 43 → 6 | 11.7 → 9.6 s |
  | actors-list | 382 → 324 | 382 → 45 | 92.7 → 56.8 s |
  | dialog-frame | 77 → 67 | 77 → 15 | 25.6 → 20.6 s |
  | dialog-reason | 86 → 77 | 86 → 12 | 24.4 → 16.4 s |

- 2027-01-02: fail-first, on main aaea0ceab. That's main's walk.ts
  plus only the `holdCloseMs` test seam, with 572's walk.walk.ts.
  `--changed origin/main --tiers web`, exit 1, with three failures,
  as intended:
  - the bound: "five controls no load draws cost 5 probe loads beyond
    the clean walk's 0: expected 5 to be at most 1";
  - the timeout: "left pending: …times-out-while-its-walk-closes…
    .pending-trace.zip";
  - 588: `['failed.png', 'trace.zip']` where four files are expected.
  The sessionStorage case passes on main, which used a fresh page for
  each probe.
- 2027-01-02: the mutant, the fix without `forget`, exit 1. The
  sessionStorage case fails ("on load: dead controls: …"), and so do
  30 other walks, each with a probe load cut by a `?connection=…`
  navigation. The console lead had read that src/ uses no
  sessionStorage. That's true, but effect/ui's BrowserRouter keeps
  scroll positions in sessionStorage, keyed in `history.state`. So
  clearing it before each load is load-bearing, not only hygiene.
- 2027-01-02: the plants for the timeout and for 588 are in
  `test/system/web/artifacts-plant.walk.ts`, a file that's skipped
  unless `SHEM_CONSOLE_PLANT_ARTIFACTS=1`. It shows as a skipped file
  in the web tier's count. One case in walk.walk.ts runs it in a child
  vitest, with the artifacts on and in a fresh temporary folder. It
  asserts that the child ran exactly the two planted cases, that both
  failed, that there was no ENOENT and nothing pending, and which
  files each folder kept. An earlier version shared process env
  between two cases. A timed-out body ran on past its bound and put
  the env back while 588's walks were starting. In the child, the
  settings and the timed-out body both end with it. The case is
  self-contained, so no order of cases or `-t` changes what it sees.
- 2027-01-02: `--changed origin/main` on the branch, after 585, exit
  0: unit 858, integration 2, web 143 with 3 skipped and 4 todo, and
  parity 30.
- 2027-01-02: on the squashed commit, on 1742c87ad, all through the
  runner. `--changed origin/main`, exit 0: unit 864, integration 2,
  web 145 with 3 skipped and 4 todo, and parity 30. The plant file
  was counted as one skipped file. Then `--properties --changed
  origin/main`, exit 0: Firefox and WebKit 145 each, integration
  (full), web timing and Cluster.
- 2027-01-02: CI, Intel Firefox, before and after 572. Before, on
  fde4edd (run 53240096095, job 164878095548): the web on Firefox
  tier failed after 5239 s. dialog-reason.walk took 279 s and timed
  out at 240 s, and reach.walk took 147 s and failed at 120 s.
  After, on 939f686 (run 53253993271, job 164921514605): the tier ran
  2167 s. dialog-frame.walk took 114 s (4 cases), dialog-reason.walk
  131 s, and reach.walk 68 s, all passing. The tier's only failures
  were the two "lost (garbled)" header cases, which are ticket 575's.
  The job was red for 575 alone, not for time.
