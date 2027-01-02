---
id: 588
title: "Console walks: a timed-out walk's trace rename races close and throws ENOENT"
state: open
kind: bug
area: [console, test, web]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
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

From reading `test/system/web/walk.ts` (not yet run): `close()` sets
`artifacts.trace` to the pending path before
`context.tracing.stop({ path })` has written it. A timeout calls the
`onTestFailed` handler while `close()` may still be waiting on
`tracing.stop`. The handler sees `artifacts.open` false and the pending
path set, and its `renameSync` throws on the file that doesn't exist
yet. The failure's trace is lost, the very one the artifacts exist to
keep, and the job's log shows errors that aren't the test's.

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
