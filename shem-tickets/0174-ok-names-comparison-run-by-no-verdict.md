---
id: 174
title: "The ok-names comparison (test-all.mjs, Golem's parallel.mjs) is run by no landing verdict: wire it in or delete it"
state: open
kind: chore
area: [tests, provider-golem]
assignee: ae3e45c1ff0b4a32a (after ticket 123 and Cluster's run-count fix)
created: 2026-12-27
updated: 2026-12-27
decisions: []
resolution: null
closed_by: null
---

## Problem

The comparison of a run's `ok` names with a recorded list is made only by
`code/test-all.mjs` (each package's `test/ok-names.txt`, Golem's
`scripts/parallel-names.txt`), when run without `--only`, and by Golem's
`scripts/parallel.mjs` (`npm run test:parallel`). No landing's verdict
runs either. Landings run each package's own suites and Golem's
`test.sh` parts through `golem-server.mjs`, so the lists are not checked
and can drift (found at ticket 145's landing, 2026-12-27: no log under
the landings' folders shows the comparison run). Either make one verdict
run it, with its lists refreshed in the same commit, or delete it and
its lists.
