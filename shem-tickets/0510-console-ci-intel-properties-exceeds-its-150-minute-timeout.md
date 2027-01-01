---
id: 510
title: "Console CI: the Intel runner's properties job ran past its 150-minute timeout"
state: open
kind: ci
area: [console, ci]
assignee: console-ci-split-510
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

On jdegoes/shem, run 53140151626 (3a93f3d) cancelled its
`properties (macos-15-intel)` job at 150 minutes, the job's
`timeout-minutes` (decision 1023). Every tier that had finished had
passed. The job had just started `integration (full)` when it was
stopped. The other seven jobs passed.

The console workflow sets `cancel-in-progress: false`, so a newer push
cannot cancel a job that has started. This cancellation was the
timeout.

The Intel runner's two browser tiers, run one file at a time, have
grown with each batch of walks:

| Run | Sync | Firefox | WebKit | Job |
| --- | --- | --- | --- | --- |
| 52975614113 | (1023) | about 36 min | hit 90 min | timed out at 90 |
| 53122538481 | db7d069 (439) | 3304 s | 2607 s | passed, about 122 min |
| 53140151626 | 3a93f3d (after 206) | 4763 s | 3414 s | timed out at 150 |

Inference, not verified: ticket 438 (main e454b387e, Shem 82f5881)
runs the web tier's files in parallel, at most half the runner's
cores. Locally that took Firefox from 977 s to 208 s. On the Intel
runner it should help too, but how much depends on its cores. No run
with 438 in it has finished yet.

## Expected

The Intel runner's properties job finishes inside its timeout with
room to spare, and its time does not grow toward the limit with each
new walk.

## Plan

- The trend decides, not one run: Firefox grew 1459 s in one span,
  with 206's and 461's walks, and each new screen adds walks.
- Record the Intel properties job's per-tier times from the next two
  runs that finish at or after 82f5881 (438).
- Close this ticket only if, in both, Firefox plus WebKit stay under
  about 60% of the 150 minutes (5400 s).
- Otherwise split the browser tiers into jobs of their own, each with
  its own timeout, before the next console feature lands. Log it as a
  decision.

## Done when

- The two runs' per-tier times are in this Log, with Firefox plus
  WebKit against the 5400 s line.
- Either both are under it, or the split has landed with two green
  runs after it.

## Log

- 2027-01-01: filed by the console lead from run 53140151626's job log
  (job 164561417959), which the CI watch had mislabelled as superseded.
  The watch now marks a cancelled job whose steps had run as red.
- 2027-01-01: plan set by the coordinator: two finished runs, a 60%
  line for the browser tiers, else split them before the next feature.
  The coordinator's count of the last 25 runs found this the only
  cancelled job whose steps had run.
- 2027-01-01: first of the two runs, added by the console lead:
  Console run 53157837809 (73a0268, after 438's 82f5881), Intel
  properties job green in 86 min (15:30 to 16:56 UTC). Tiers: build
  51 s, unit (full budgets) 129 s, web timing 30 s, web on Firefox
  2481 s, web on WebKit 1527 s, tui timing 31 s, integration (full)
  436 s, golem actor detail 0 s, web on Cluster 79 s. Firefox plus
  WebKit: 4008 s, under the 5400 s line (74% of it). The second
  finished run decides.
- 2027-01-01: the next two finished runs, added by the console lead.
  Both Intel properties jobs stopped at web on Firefox (ticket 549's
  reds), so WebKit did not run in either:

  | Run | Sync | Build | Unit | Web timing | Firefox |
  | --- | --- | --- | --- | --- | --- |
  | 53169164258 | 7c2c76a | 54 s | 156 s | 37 s | 3929 s, failed |
  | 53176609175 | 938d2ec | 139 s | 197 s | 38 s | 4044 s, failed |

  Firefox alone is 3929 and 4044 s, up from 2481 s. With the last
  WebKit time (1527 s), Firefox plus WebKit comes to 5456 and 5571 s,
  over the 5400 s line in both. Those sums are projections, since
  WebKit did not run. Firefox alone is 73% and 75% of the line. So by
  the Plan, the browser tiers are split into jobs of their own before
  the next console feature lands. How much of Firefox's growth is
  549's slow walks, and how much is new walks, is not yet known.
- 2027-01-01: the split, on branch console-ci-split-510 (decision
  1264).
  - The runner (`test/run.mjs`) takes `--tiers <names>`, a
    comma-separated list of tier names, through `selectTiers` in
    `test/tiers.mjs`. It runs those tiers in the run's order. A name
    that is none of the run's tiers exits 2, naming the tiers, before
    the lock and the build.
  - Unit cases in `test/unit/test-scripts.test.ts` cover the order,
    trimming, an unknown name, a properties tier given to `npm test`,
    and an empty list. In `test/integration/test-run.test.ts`, the
    real runner exits 2 on an unknown name, with no lock or tier
    started, and `--planted --tiers tui,unit` starts unit, then tui.
  - `console.yml` is now `suite: [test, properties-firefox,
    properties-webkit, properties-rest]`. Each properties job runs
    `npm run properties -- --tiers "<its tiers>"` and installs only
    its own browsers. Only properties-rest installs shem-cloudflare's
    and shem-cluster's dependencies. The Intel runner's Firefox job
    gets 100 min, and the rest keep 90.
  - A unit check holds that the three jobs name every properties tier
    exactly once.
  - The matrix, parsed with `yaml` and expanded by hand, gives 16
    jobs, as intended.
  - Job names stay `<suite> (<os>)`, so the Intel evidence trail reads
    `properties-firefox (macos-15-intel)`, `properties-webkit
    (macos-15-intel)` and `properties-rest (macos-15-intel)`. The old
    `properties (macos-15-intel)` quoted above is the single job
    before the split.
- 2027-01-01: runs on main 42d9e7e71, each its own step under the
  lock.
  - `--changed origin/main` passed (pid 45412, exit 0). The change to
    `run.mjs` and `tiers.mjs` runs every plain tier, the runner's own
    tests among them: unit 5 s, integration 58 s, web 172 s, tui
    140 s, parity 58 s, acceptance 1 s.
  - At the lead's ruling, every properties tier ran through the three
    commands exactly as the new jobs run them, not plain `--properties
    --changed`. So CI's first run is not their first. All three exited
    0:

    - properties-firefox, `npm run properties -- --tiers "web on
      Firefox"` (pid 12494): web on Firefox 291 s.
    - properties-webkit, `--tiers "web on WebKit"` (pid 52618): web on
      WebKit 232 s.
    - properties-rest, its six tiers (pid 31964): unit (full budgets)
      6 s, web timing 25 s, tui timing 23 s, integration (full) 59 s,
      golem actor detail 62 s, web on Cluster 33 s.

  - `evidence/ticket-510/`: each run's runner lines.
- 2027-01-01: the workflow cannot run locally. Its first CI run after
  the sync is its system test, cited here when it finishes, and the
  ticket closes after two green runs.
- 2027-01-01: one more finished run before the split, added by the
  console lead. Console run 53188815595 (84fd0a3, main c4a0a0436) went
  green on every job. Its Intel properties job ran web on Firefox in
  2972 s and web on WebKit in 2686 s, 5658 s together: over the 5400 s
  line with both tiers measured, not projected. WebKit's 2686 s is up
  from 1527 s. This confirms the split. The split's own runs come from
  Shem 7d2fce6 onwards.
- 2027-01-01: the split's first CI run, its system test, added by the console
  lead: run 53197505276 on Shem 7d2fce6 (main 6579114). All 16 jobs were green.
  properties-firefox (macos-15-intel) took 46 min of its 100 (21:38 to 22:24),
  with web on Firefox at 2506 s. properties-webkit (macos-15-intel) took 58 min
  of its 90. The browser jobs passed on every OS without shem-cloudflare's or
  shem-cluster's dependencies. One more green run closes the ticket.
