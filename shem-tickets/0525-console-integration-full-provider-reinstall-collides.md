---
id: 525
title: "Console integration (full): two files reinstall one provider at once, and the second fails on its lock"
state: closed
kind: test
area: [console, tests]
assignee: console-reinstall-wait
created: 2027-01-01
updated: 2027-01-01
decisions: [1263]
resolution: fixed
closed_by: console-reinstall-wait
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
- 2027-01-01: the lead asked for one of the two fixes, whichever holds
  for any number of files at once. A lock that waits would not hold:
  the second file's reinstall (`rm -rf node_modules/shem`), or
  Cluster's build (`rm -rf dist`), would run under the server the first
  file started from them. So each step now runs once per run
  (`test/fixture/providers.ts`, decision 1263). The first file to reach
  it claims it, and the others wait for it. The integration and web
  projects' globalSetup makes the run's folder of claims. Both
  fixtures and both FULL files now call `providerReady`, and
  `lock.mjs` is unchanged.
- 2027-01-01: fail first. `test/integration/provider-ready.test.ts`
  prepares Cluster twice at once. On main's behavior (each caller runs
  its own `npm run reinstall`, planted as the fixture) it failed with
  the ticket's message: "[lock] …/code/shem-cluster is locked: pid
  43429 is running its install of shem-cluster". With the fix it
  passes. `evidence/ticket-525/fail-first.log.gz`.
- 2027-01-01: tiers on main bbf3de6ec. The `vitest.config.ts` change
  runs every tier.
  - `--changed origin/main` passed (pid 72096, exit 0): unit 9 s,
    integration 60 s, web 156 s, tui 112 s, parity 48 s, acceptance
    1 s.
  - `--properties --changed origin/main` passed (pid 81104, exit 0).
    Integration (full) passed in 117 s, 42 files. Unthrottled steps:
    Cluster's reinstall 6.8 s and build 15.2 s, Cloudflare's
    reinstall 11.4 s and build 1.2 s.
  - `changed.log.gz` and `properties.log.gz`.
- 2027-01-01: the wait's bound, measured under the E-core throttle as
  the lead asked: `taskpolicy -c background nice -n 18 node
  test/run.mjs --repeat "integration (full)" 3`, at 8 files (pid
  67048, 3 of 3 passed, 217 to 256 s each). I used the full tier
  because only its files build the providers. Step times, runs 1, 2
  and 3:

  | Step | Run 1 | Run 2 | Run 3 |
  | --- | --- | --- | --- |
  | Cluster reinstall | 14.3 s | 22.0 s | 15.4 s |
  | Cluster build | 63.9 s | 43.3 s | 44.9 s |
  | Cloudflare reinstall | 11.9 s | 10.7 s | 15.6 s |
  | Cloudflare build | 6.0 s | 1.2 s | 1.5 s |

  At 3× the slowest per step, with a 30 s floor, a reinstall's wait
  is 70 s and a build's 195 s. Both exceed the 120 s hook default. So
  each hook or test that prepares a provider now adds its waits to
  its own bound (`hookMs`): `actors-list.test.ts`,
  `actor-tabs.test.ts`, `events.walk.ts` under
  `SHEM_CONSOLE_CLUSTER=1`, and the new test. The FULL files' hooks
  were already 600 s, above 60 + 70 + 195 s. After the change,
  direct runs passed: those integration files under
  `SHEM_CONSOLE_FULL=1` (3 of 3), the events walk on Cluster, and
  unit (73 files). `throttled.log.gz` and `after-wait.log.gz`.
- 2027-01-01: the `hookMs` edits came after pid 81104, so they were
  rerun through the runner against 329577f96, the commit 81104 ran
  on. Main's bafce3939 had changed `code/shem-cloudflare`, so each
  run took every tier.
  - `--changed 329577f96` passed (pid 58163, exit 0): unit 9 s,
    integration 55 s, web 146 s, tui 102 s, parity 35 s.
  - `--properties --changed 329577f96` passed (pid 11449, exit 0).
    Integration (full) took 73 s, golem actor detail 75 s and web on
    Cluster 35 s.
  - `hookms-changed.log.gz` and `hookms-properties.log.gz`.
- 2027-01-01: rebased onto main a11254164, which adds ticket 347
  (4edd1db88) and ticket 548, whose change is outside
  `code/shem-console`. The two share no files, but under decision 1203
  overlap is by reach: 525's `vitest.config.ts` reaches every test,
  347's TUI tests included. So, at the lead's ruling, the plain tiers
  were rerun on the rebased commit: `--changed a11254164` passed (pid
  54768, exit 0). Every tier ran: unit 9 s, integration 48 s, web
  147 s, tui 104 s, parity 36 s, acceptance 0 s. The properties runs
  stand, since 347 reaches none of the Cluster or Cloudflare fixtures.
  `rerun-347.log.gz`.
- 2027-01-01: CI, added by the console lead (decision 1203): the first
  green console run after this landing is run 53188815595 on Shem
  84fd0a3 (main c4a0a0436, which has this landing), with all 8 jobs
  green, Intel properties included. It was held while the two red Intel
  Firefox runs (7c2c76a, 938d2ec) were looked into. Those reds came on
  code that this run later passed, so they are intermittent and tracked
  in ticket 549, not caused by this landing.
