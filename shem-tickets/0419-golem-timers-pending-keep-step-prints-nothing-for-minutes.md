---
id: 419
title: "Golem: timers-pending prints nothing while it keeps 10,000 calls, so the 5-minute watchdog stops it as hung"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [599, 1030]
resolution: null
closed_by: null
---

## Problem

`scripts/timers-pending.mjs` (pool part) keeps `PENDING` (10,000) timed
calls through the router, 16 at a time, before it prints its first line
(`# timers-pending: 10000 kept in <ms> ms`). test.sh runs it under
`checked timers-pending 5`, which stops a check that prints no `ok`,
`not ok` or `#` line for 5 minutes.

On ticket 146's run f146m the keep step took 220158 ms, 73% of the
watchdog's 300 s, with nothing printed. On f146p (main 500d28767, the
same 146 code) the step ran past 300 s and the watchdog stopped it:

> not ok - timers-pending: no progress for 5 min (no ok, not ok or #
> line since 2026-12-31T08:28:40.187Z): stopped as hung

The check was not hung. The run's kept server log
(`/Users/john/.tmp/t127/f146p-evidence/2026-12-31T08-37-38-815Z-20994/`)
shows calls reaching the 16 timer agents (`ShemFunction("timers-<i>")`)
at a steady rate the whole time: per minute from 08:28, 656 (a part
minute), 1730, 1662, 1735, 1817, then 1248 up to the stop at 08:33:40.
That is 8848 of the 10,000 in 5 minutes. The machine's load average was
11 to 34 (median 18) on 32 cores, with the console branches' builds
running outside the suite lock. f146m kept about 2700 a minute.

## Expected

A step that is making progress is not called hung. The watchdog's job
is to stop a check that has stopped, not to bound how long a step that
is still working may take.

## Plan

- Print a progress line each 1,000 calls kept (`# timers-pending: <k>
  kept in <ms> ms`). The watchdog then sees a line about every 20 to 40
  seconds while the step works, and still stops a step that stalls.
- Keep the watchdog's 5 minutes. No raised bound.

## Done when

- The keep step prints its progress lines, and a live pool part passes
  with them.
- A stalled keep, such as a mutant that stops the keeping after 1,000,
  is still stopped by the watchdog.

## Log

- 2026-12-31: filed from ticket 146's run f146p (agent ae3e45). Not
  ranked yet: for the coordinator.
- 2026-12-31: ranked ahead of ticket 300: it is cheap, and it removes a
  false hold from every run (the coordinator). While it is open,
  `parts-judge-ex.py` accepts its words in part pool only when the
  part's kept server log shows keeps reaching the timer agents in the
  last full minute before the stop. Words alone could hide a real hang
  (decision 1030, provisional). On f146p's log, the check found keeps
  in that minute and accepted the line.
