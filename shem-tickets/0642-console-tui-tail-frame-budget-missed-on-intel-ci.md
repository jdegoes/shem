---
id: 642
title: "Console: the TUI tail's p95 frame missed its 50 ms budget on Intel CI"
state: open
kind: bug
area: [console, tui]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

On jdegoes/shem CI run 53281771755 (Shem 8b02b73), the
`properties-rest (macos-15-intel)` job (165010298422) failed one
case: `test/system/tui/first-slice-timing.frames.ts`, "the tail at
1 000 events a second: the median p95 frame is under 50 ms". It
printed:

```text
[timing] tui tail: p95 frame per run 51.0, 47.5, 46.2, 171.3, 76.1 ms
(median 51.0); longest 107.3, 151.7, 86.2, 243.6, 187.4 ms;
rows held 2890, 2670, 2960, 2350, 2680
```

The same job's three earlier runs passed, with medians 17.3 ms (run
53270300205), 32.0 ms (53260628433) and 28.3 ms (53253993271).

What is known:

- Between the last passing run (Shem 5a42f5f) and this one, the
  console's src and the TUI tests did not change. The core changes
  (`cli/serve.ts`, `internal/history.ts`, `internal/hop-by-hop.ts`)
  are not imported by this file, which runs against the firehose
  fixture. So decision 1207 does not send it to main-18.
- The web tail timing in the same job passed, but one of its five
  runs had a p95 of 84.6 ms against 3.8 to 8.4 ms for the others.
  That points to a loaded runner for part of the job. This is an
  inference, not verified.
- The budget is fixed at 50 ms and is not scaled by runner speed:
  ticket 591 left the timing budgets unscaled by design.

Not known: whether Intel runners now pass this case often enough to
keep as a gate, and whether one slow run out of five can move the
median this far. Here, two runs of five were over 50 ms, and the
median run was just over.

## Expected

The TUI tail's frame budget fails when the TUI renders frames too
slowly, not when an Intel runner is slow for part of the job.

## Done when

- The case's recent Intel CI history, and that of the web tail
  timing, is in the Log: each run's per-run p95s, taken from the job
  logs.
- One of these is decided and logged as a decision, with its reason:
  - the budget holds, and a planted slow runner still fails it;
  - the case measures something a loaded runner cannot move, such as
    frame work rather than wall time (the web tail already reports
    work apart from duration), with a planted slow render that
    still fails it;
  - Intel keeps the case as evidence only, printed and not gating;
  - the verdict takes the lower median of two independent batches of
    five;
  - each timing verdict prints ticket 591's benchmark factor beside
    it. A red on a runner whose factor is above 2 is labelled as
    likely load and retried once, and the first verdict still counts
    toward the trend.

  Whichever is chosen, the budget itself stays 50 ms, since it is
  what the user feels.
- A fail-first plants a render slow enough to break the budget, next
  to a passing control of the same command (decision 1423).
- TUI timing passes through the runner (`--properties --changed
  origin/main`).
- The Shem console guide's testing section says how the case is
  judged.

## Log

- 2027-01-02: filed by the console lead from CI run 53281771755, the
  first console run on main since 5a42f5f that was not cancelled
  before it started.
- 2027-01-02: the coordinator added the last two options above. It
  agreed that timing budgets stay unscaled, and said the verdict
  needs a rule for noise, or Intel will keep going red at random.
  Until that rule is decided, this red counts as runner noise.
