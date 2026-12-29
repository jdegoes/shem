---
id: 318
title: Golem's parts fail on a fresh tree (deploy writes managed files into code/) and on deploy-nothing-held-after's noise-based bound
state: closed
kind: test
area: [provider-golem, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-29
updated: 2026-12-29
decisions: [873, 874]
resolution: fixed
closed_by: 5dca518
---

## Problem

Ticket 303's landing (s303d, 2026-12-29) held in Golem's parts on two
failures. Neither comes from 303's change. The log is
`/Users/john/.tmp/agent-a823-logs/t303/s303d/golem-parts.log`.

1. **tree-unwritten (ticket 32's R10)**: "part shared wrote nothing to
   code/ ...: the tree changed while they ran". Right after the shared
   part's server started, a `golem deploy` run in `code/shem-golem`
   applied Golem 1.6.5's check, "Planned required changes for
   dependencies and configurations" (ticket 108). It wrote `AGENTS.md`,
   76 `.agents/skills/*/SKILL.md` and the `.claude` link into the
   package, all at 03:10:24. All three are git-ignored, so `git status`
   stays clean. The suites build with `--skip-check`, but `golem deploy`
   has no such option (ticket 108).

   It fails only in a tree without those files. s163b (2026-12-28)
   passed on the same CLI because its tree had them from an earlier
   run; 303's tree is newer. The guard is right, but its verdict
   depends on the tree's history. A rerun in the same tree passes
   because the files then exist, which hides the fault.
2. **deploy-nothing-held-after** (`scripts/deploy-check.mjs`): "40
   requests in the 4000 ms after it returned, the longest 547 ms (bounds
   454 ms to 472 ms, their lags 0 ms to 9 ms)". The reference was router
   #106's 558 ms, the most of 21 unheld router requests during the
   deploy, less 2 times its 52 ms lag. Read from the code, not measured:
   the bound compares the maximum of 40 samples with the maximum of 21,
   each corrected by a noisy lag. Drawn from one distribution, the
   larger sample's maximum is the higher about 40/61 of the time. So a
   failure does not show that any request was held.

## Expected

Each part gives the same verdict in a fresh tree and in an old one.
deploy-nothing-held-after fails only when a request after the deploy
returned was held.

## Plan

The coordinator's rulings, 2026-12-29:

- There is no known-fail list for Golem's parts: it would be new
  machinery that masks failures, and both faults are cheap to fix.
- (1) The shared part deploys from a scratch copy of the app, outside
  `code/`, so Golem's managed files land there. Its check first deletes
  the ignored managed files (`AGENTS.md`, `.agents`, `.claude`) from
  `code/shem-golem`, so the fresh-tree case runs every time.
- (2) deploy-nothing-held-after's bound is derived from what holding
  means, not from noise maxima. A request the deploy held waits at
  least the deploy's own hold, which is measured. The bound sits between
  the unheld requests' spread and that hold. A mutant holds one request
  after the deploy returns, and the check must catch it in its own words.

## Done when

- The tree guard passes in a fresh tree, its managed files deleted
  first, and a mutant deploying from the package folder again is caught.
- deploy-nothing-held-after's bound is derived as above, written in the
  check, and its mutant is caught by its own words.
- Golem's README describes both, and ticket 303's landing is requeued
  behind this ticket's.

## Log

- 2026-12-29: filed by agent-a823b6689371f217e from s303d's hold, the
  coordinator ruling and assigning it to ae3e45.
- 2026-12-29: the coordinator widened (1): the scratch copy is made in
  one place, the deploy helper every part calls, with a static gate
  refusing any script that runs Golem's check in the package folder,
  rather than editing each script.
- 2026-12-29: built (decision 873). (1) `scripts/golem-server.mjs`
  sets `SHEM_GOLEM_SCRATCH_APP`; `scripts/deploy.mjs` deploys from a
  copy made there (`scripts/scratch-app.mjs`), its build markers
  rewritten. `scripts/tree-copy-check.mjs --snap` deletes the managed
  files first. `scripts/deploy-place-gate.mjs` (setup, five mutants)
  and a live mutant in the deploy part, `deploy-in-package`, caught by
  `tree-unwritten`. (2) `scripts/held-after.mjs`: the bound is the
  midpoint of the unheld spread and the deploy's least reported load,
  plus twice each request's lag. `scripts/held-after-check.mjs` judges
  s303d's recorded run with it: it passes (bounds 1,892 ms to
  1,910 ms), and one request held for the load is caught as held.
- 2026-12-29: the coordinator: not making the case must fail the
  check, never pass it (it does: a wrong entry), and PLAIN=1 must not
  reach a verdict run. test.sh refuses PLAIN and DEPLOY in the deploy
  part by name.
- 2026-12-29: f318b held, both parts' tree guards passing: (1)
  `stream-paths-bridge-built`: `golem generate-bridge` runs Golem's
  check too, and in the fresh tree it asked to write the managed files
  and, non-interactive, failed. It now runs from a scratch copy with
  `-Y`, and the gate covers it (mutant `bridge-in-package`). (2) The
  deploy-in-package mutant's caught line carried `--same`'s verdict
  on a second line, read as a failure; it now takes the verdict line
  alone, caught only by a failing one.
- 2026-12-29: f318c (HEAD 5dca51818 on main 31d030289) passed every
  check of 318's: the 15 offline gates; tree-unwritten for the shared
  and deploy parts in a fresh tree; the live deploy-in-package mutant
  caught; the bridge's checks; deploy-nothing-held-after (the longest
  of 40 requests 546 ms, bounds 2,685 to 2,701 ms, the load 4,376 ms).
  Its one failure was DR-10 in ticket 287's exact words, off 318's
  path. The coordinator ruled that a landing holds only on what it
  could have caused (decision 874), and 318 landed from f318c's own
  logs, main unmoved and HEAD the same. Closed.
