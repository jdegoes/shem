---
id: 546
title: "Console tests: head-fit's exhaustive law timed out at 60 s on the Intel runner"
state: closed
kind: test
area: [console, tests, ci]
assignee: console-head-fit-546
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: console-head-fit-546
---

## Problem

On jdegoes/shem, run 53176609175 (938d2ec) failed `test (macos-15-intel)`
in its unit tier:

```text
FAIL unit test/unit/head-fit.test.ts > a column is as wide as the wider
of its header and its cells (ticket 439) > law: what is kept fits the
room, or is the columns that always stay; a wider room keeps all a
narrower
TestTimeoutError: Test timed out in 60000ms.
```

The law is deterministic and exhaustive. It walks every generated
table, every face and every room, and inside that walk it calls
`assert.include` once per column kept before. Neither the law nor its
code under test (`src/core/screens.ts`) has changed since ticket 439
(main 133e17879). On that runner the whole unit tier took 145 s,
against about 8 s on the development machine, so this law was near its
limit there already.

Inference, not verified: the runner's speed varies from run to run, and
this law crossed 60 s on a slow one. It is not a regression in the fit.

## Expected

The law's cost is measured and bounded. It checks the same cases and
finishes well inside its limit on the slowest CI runner.

## Plan

- Measure the law's time on this machine, and read it from the Intel
  runs' logs where it passed.
- Make it cheap without dropping a case: build `tables()` once, compare
  kept ids through a Set, not `assert.include` in the inner loop, and
  assert once per room with a message naming the first failure.
- If it is still slow, give it an explicit timeout from the measurement
  (the Intel factor times a margin), not the default.

## Done when

- The law checks the same cases (the generator's coverage test
  unchanged), and its planted twin still fails.
- Each head-fit law's own time on the development machine is at most a
  tenth of its CI limit: under 6 s against the 60 s default, since the
  Intel runner is about 10× slower. The before and after times are in
  this Log.
- The next green Intel `test` job's head-fit time is in this Log, as the
  check.
- Unit passes through the runner.

## Log

- 2027-01-01: filed by the console lead from run 53176609175's Intel
  `test` job log.
- 2027-01-01: the Intel `test` job's times, one gh query per run, as
  the coordinator asked. The unit tier, then head-fit.test.ts as a
  file (7 tests):

  | Run | Sync | Unit tier | head-fit.test.ts |
  | --- | --- | --- | --- |
  | 53115259272 | 2158082 | 75 s | (not read) |
  | 53122538481 | db7d069 (439) | 89 s | 36.1 s |
  | 53157837809 | 73a0268 (438) | 114 s | 59.4 s |
  | 53169164258 | 7c2c76a (207) | 68 s | 29.7 s |
  | 53176609175 | 938d2ec | 145 s, failed | 78.8 s, failed |

  No step up at 73a0268 or later: 7c2c76a, after 438, 497, 458 and 207,
  was the fastest of them. The times scatter by more than 2× with no
  trend in the landings, so the runner's speed is the cause, not a
  change. The file is heavy there all the same: 30 to 79 s against a
  60 s limit per test, so the fix in the Plan stands.

- 2027-01-01: Done-when given a number by the coordinator: each law
  under a tenth of its CI limit locally (6 s for 60 s).
- 2027-01-01: the fix, on branch console-head-fit-546 (main
  ff018ecd8), as the Plan had it. `tables()` is built once (`TABLES`)
  for every law. The fit law keeps each room's kept ids in a Set, and
  the note law compares against a Set of kept ids instead of
  `kept.some` per column. Each of those two laws now finds its first
  failure and asserts once (`assert.isNull`), naming the face, the
  room and what broke. The cases are the same, and the generator's
  coverage test is unchanged.
- 2027-01-01: each law's own time on the development machine,
  `vitest --reporter=verbose`, 3 runs each, before and after:

  | Law | Before | After |
  | --- | --- | --- |
  | kept at least as wide as its header | 210 to 219 ms | 211 to 212 ms |
  | fits the room; a wider room keeps all | 4972 to 5191 ms | 165 to 167 ms |
  | the note names each column dropped | 705 to 731 ms | 184 to 188 ms |
  | planted: cells alone | 1 ms | 1 ms |

  Every law is now well under 6 s, with the slowest at 0.21 s. No
  explicit timeout was needed. The planted twin still fails, and its
  test passes. A wrong fit planted for one run (a room 40 cells wider
  on every eighth room) failed the fit law with "terminal room 0:
  kept 25 wide, and drops a column that could go", so the rewritten
  law still sees a break.
- 2027-01-01: unit through the runner, `--changed origin/main` (pid
  56163, exit 0). It chose unit alone, on `head-fit.test.ts`, and no
  properties tier, so no properties run. `evidence/ticket-546/`.
- 2027-01-01: lands open, at the lead's ruling. The last Done-when
  item, the next green Intel `test` job's head-fit time, is read from
  the first finished run at or after this sync, and the ticket closes
  then.
- 2027-01-01: the check, added by the console lead. The first green Intel `test`
  job after this landing is in run 53197505276 on Shem 7d2fce6 (main 6579114),
  with all 16 jobs green. head-fit.test.ts took 3.3 s there (7 tests), against
  30 to 79 s before, and the unit tier took 65 s. Closed.
