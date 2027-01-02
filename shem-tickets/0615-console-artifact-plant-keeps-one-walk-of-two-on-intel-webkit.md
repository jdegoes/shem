---
id: 615
title: "Console: the artifacts plant keeps one walk's files of two on Intel"
state: closed
kind: bug
area: [console, web]
assignee: a35b1
created: 2027-01-02
updated: 2027-01-02
decisions: [1296]
resolution: fixed
closed_by: t615b
---

## Problem

On CI run 53260628433 (jdegoes/shem d9467e73, the first run with
ticket 575), the `properties-webkit (macos-15-intel)` job (164945572801)
failed one case of 154:

```text
FAIL web test/system/web/walk.walk.ts > the walk helper > a failed
case keeps its walks' traces in its folder: one that times out while
its walk closes, one of two walks (#572, #588)
AssertionError: #588: both walks' files: expected [ 'failed.png',
'trace.zip' ] to deeply equal [ 'failed-2.png', 'failed.png',
'trace-2.zip', 'trace.zip' ]
```

The case runs `artifacts-plant.walk.ts` in a child vitest. The
child's two planted cases both failed, as the case asserts before
this line, but "a case of two walks" kept only one walk's files. The
parent case took 89.8 s, and the walk file 444 s. Every other job in
the run passed this case.

Two readings, neither tested:

- The child's "a case of two walks" has a 60 s bound. On Intel WebKit,
  two `startWalk` and `close` pairs may not fit in it. The case then
  times out during its second walk, which counts as failed, as the
  parent expects, but leaves one walk's files. The parent checks that
  the child's cases failed, not why they failed.
- The second walk's files are lost on a slow close, a gap in 588's
  naming of a case's second walk.

## Expected

The plant proves 588 on every runner: it fails only if a second
walk's files are lost.

## Done when

- The cause is shown from the child's output. The parent case prints
  the child's failure message for "a case of two walks". It is "the
  case fails after both walks closed" or a timeout.
- The parent asserts the reason for each planted failure, not only
  that it failed: the two-walk case must fail with its own thrown
  message. A timeout there fails the parent with a message that says
  so.
- If the cause is the bound, the child's bound covers two walks on
  the slowest runner (through ticket 591's function once it lands,
  or a stated margin until then). If the cause is lost files, the fix
  goes in `walk.ts`'s failure handler, with the plant as its
  fail-first.
- The web tier passes through the runner (`--changed origin/main`),
  and the next CI run's Intel WebKit job passes this case.

## Log

- 2027-01-02: filed by the console lead from CI job 164945572801. It
  goes to a35b1, who wrote 572 and 588, after ticket 589.
- 2027-01-02: cross-linked with ticket 591 at the coordinator's
  request. If the bound reading is confirmed, it is the same shape as
  591's Done-when item that a test's limit covers the bounds of its
  steps. 591's check then covers multi-walk planted cases. The
  parent's assertion of each planted failure's reason stands on its
  own, whatever the cause.
- 2027-01-02: the same failure on Intel Firefox in the same run (job
  164945572840): the same assertion, with the parent at 81.3 s. So it
  comes from the Intel runner, not from WebKit, which fits the bound
  reading. The title now says Intel.
- 2027-01-02: built on console-artifacts-reason-615. The parent now
  reads each planted case's failure from the child's output, prints
  both and the child's `[walk]` lines, and asserts the reasons: the
  timed-out case by `Test timed out in 10000ms`, the case of two
  walks by its own throw. A timeout there fails the parent with "the
  case of two walks ran past its N ms bound (PLANT_TWO_WALKS_MS), so
  its files say nothing of 588". The bound is `PLANT_TWO_WALKS_MS` in
  `walk.ts`, beside the other bounds for ticket 591's scan: 180 s
  (decision 1296), with `$SHEM_CONSOLE_PLANT_TWO_WALKS_MS` as a seam.
  The parent's limits grow with it.
- 2027-01-02: locally, each of the child's walks takes 2.0 to 2.4 s
  to its close (9 walks, three runs at background priority), so two
  with their traces take about 5 s: the old 60 s bound was 12x that.
- 2027-01-02: fail-first, all under the suite lock. On main
  d38c32ac0 with the child's bound cut to 4 s by hand, the parent
  failed 3 of 3 with CI's own assertion, `#588: both walks' files:
  expected [ 'failed.png', 'trace.zip' ]`. At the fix, with the seam
  at 4 s, it failed 3 of 3 with the new message, the child's words
  `Test timed out in 4000ms`. At the fix with its own bound, it
  passed 3 of 3. This shows the bound reading is consistent with
  CI's symptom, not that it was CI's cause: the next Intel run's
  printed reason will say that.
- 2027-01-02: landing runs on the squashed commit, on 93baeb672,
  after the core build and the reinstall, all exit 0. `--changed`:
  build, unit 878, integration 2, web 155 (255 s), parity 30.
  `--properties --changed`: unit (full budgets) 878, web timing, web
  on Firefox 155 (320 s), WebKit 155 (264 s), integration (full) 2,
  web on Cluster 3. Waits on the next CI run's Intel jobs.
- 2027-01-02: CI run 53281771755 (Shem 8b02b73, which carries 615 and
  the 589 follow-up), sent by the console lead: 15 of 16 jobs passed.
  Intel Firefox (job 165010298368) and Intel WebKit (job
  165010298444) passed, and each printed the same line:
  `[artifacts plant] the timed-out case: TestTimeoutError: Test timed
  out in 10000ms.; the case of two walks: Error: the case fails after
  both walks closed`. Both planted reasons are the intended ones on
  both Intel browsers: the case of two walks failed with its own
  throw, inside its bound, not by a timeout. That reads as the old
  60 s bound having been the cause, now covered by
  `PLANT_TWO_WALKS_MS`. The one red job, properties-rest on Intel, was
  the TUI frame budget (ticket 642), not this case. Every Done-when
  item is met: closed.
