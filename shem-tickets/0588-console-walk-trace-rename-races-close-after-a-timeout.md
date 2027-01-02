---
id: 588
title: "Console walks: a case's walks share one pending trace, and the rename throws ENOENT"
state: closed
kind: bug
area: [console, test, web]
assignee: console agent (console-probes-572)
created: 2027-01-02
updated: 2027-01-02
decisions: [1294]
resolution: fixed
closed_by: console-probes-572
---

## Problem

In console CI run 53228409723 (jdegoes/shem fe980b9), the
properties-firefox job on macos-15-intel (job 164846093064) timed out
on `dialog-reason.walk.ts` ("local, production, a 501 and Interrupt",
240 s) and on `reach.walk.ts` ("Actors, then an actor by Enter", 120 s).
Each timeout then added two errors of its own:

```text
Error: ENOENT: no such file or directory, rename '.../test-results/walks/
dialog-reason-walk-ts-...-local-production-a-501-and-.pending-trace.zip'
```

The cause, from reading `test/system/web/walk.ts`: the pending trace
is named after the case's folder, `<folder>.pending-trace.zip`, and a
case may start several walks. dialog-reason's case starts four. Each
walk's `close()` writes its trace to that one path, over the one
before, and each walk's `onTestFailed` handler renames it into the
folder. The first rename moves the file, and every later one meets
ENOENT. With three walks closed before the one that timed out, that's
the two errors in the log. The folder also kept only the last closed
walk's trace, under `trace.zip`.

The timeouts themselves are ticket 572's (the probe's page cost).

## Expected

A failed walk's folder holds its `trace.zip` and `failed.png` whatever
the order of `close()` and the failure handler. The handler never
throws on its own bookkeeping.

## Done when

- Fail-first, on main: a walk test that fails while `close()` is
  waiting on the trace (for example, by a stub `tracing.stop` that
  resolves after the failure handler runs) shows the ENOENT. With the
  fix, the case's folder holds `trace.zip`, and no error but the
  test's own is reported.
- The web tier passes through the runner (`--changed origin/main`),
  plus `--tiers unit` (decision 1208's interim rule until ticket 585).

## Log

- 2027-01-02: filed by the console lead from run 53228409723's
  properties-firefox (macos-15-intel) log. The cause was read from the
  code, not yet run. `walk.ts` is ticket 572's file, so this is
  planned for 572's agent after 572.
- 2027-01-02: the lead's first reading was wrong: the rename racing
  `tracing.stop`. `close()` sets `artifacts.open` false only after
  `await tracing.stop`, so a handler can't see the file unwritten. The
  console agent found the shared path instead (above), and the lead
  agreed.
- 2027-01-02: fixed on 572's branch, in its own commit (decision
  1294). Each walk in a case now has its own number. The first keeps
  `failed.png` and `trace.zip`, the next `failed-2.png` and
  `trace-2.zip`, and so on, each with its own pending trace.
  The plant is "a case of two walks" in
  `test/system/web/artifacts-plant.walk.ts`. It closes two walks and
  then fails. walk.walk.ts runs it in a child vitest and expects the
  case's folder to hold exactly `failed.png`, `failed-2.png`,
  `trace.zip` and `trace-2.zip`, with nothing pending and no ENOENT.
  On main, the folder held `failed.png` and `trace.zip` only (572's
  Log has the fail-first). Closed.
