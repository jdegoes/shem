---
id: 525
title: "Console integration (full): two files reinstall one provider at once, and the second fails on its lock"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Several console integration files run `npm run reinstall` in a
provider package before they start it:

- `capabilities-providers.test.ts` does it for `shem-cluster` and
  `shem-cloudflare`;
- `invoke-cloudflare.test.ts` does it for `shem-cloudflare`;
- `test/fixture/cluster.ts` does it for `shem-cluster`, and
  `test/fixture/miniflare.ts` for `shem-cloudflare`.

The reinstall holds the package's test lock (`code/shem/test/lock.mjs`).
A second taker fails loudly at once and does not wait. Since ticket 438
(decision 1162), integration files run up to 8 at a time. So when two
of them reach the same provider's reinstall together, one fails its
`beforeAll`.

Seen on ticket 517's branch (main 845389838 plus 517), in
`--properties --changed origin/main`, tier "integration (full)" (pid
24450). Three suites of `capabilities-providers.test.ts` failed, with
35 files passing:

```text
FAIL the capability map on Effect Cluster
Error: npm run reinstall in …/code/shem-cluster exited 1:
[lock] …/code/shem-cluster is locked: pid 37370 is running its install
of shem-cluster (…/code/shem-cluster/.test-lock); wait for it to end
FAIL the capability map on Cloudflare local (Miniflare)
[lock] …/code/shem-cloudflare is locked: pid 42760 is running its
install of shem-cloudflare …
FAIL the capability map on Cloudflare local, inspection on (Miniflare)
(the same lock, pid 42760)
```

The same tier passed on ticket 508's and 458's branches earlier the
same day. So the failure depends on which files overlap. It is a race,
not a flake. Unverified: which files held pids 37370 and 42760.

## Expected

No console test fails because another file of the same run is
installing the same provider.

## Plan

- One install per provider per run: the runner, or a vitest
  `globalSetup` for the integration project, reinstalls each provider a
  file needs once, before the files start. The files then only check
  that the install is current.
- Or each file's reinstall waits its turn on the lock (the install
  phase only), where the lock's "fail loudly" is meant for a build under
  a running suite.
- Fail first: two files reinstalling the same provider at once, planted,
  fail on the lock before the change.

## Done when

- The planted overlap fails on main and passes after the change.
- `--properties --changed origin/main` passes its integration (full)
  tier through the runner.

## Log

- 2027-01-01: filed by console-dialog-reason-517 from its properties
  run (pid 70624, exit 1), where only this tier failed. Web on Firefox
  and web on WebKit had passed.
