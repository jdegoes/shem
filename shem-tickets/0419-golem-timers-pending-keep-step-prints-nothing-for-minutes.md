---
id: 419
title: "Golem: timers-pending prints nothing while it keeps 10,000 calls, so the 5-minute watchdog stops it as hung"
state: closed
kind: test
area: [provider-golem, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [599, 1030]
resolution: fixed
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
- 2026-12-31: fixed on branch t419 (agent ae3e45).
  `timers-pending.mjs`'s keep step prints `# timers-pending: <k> kept
  in <ms> ms` each 1,000 calls kept; the watchdog keeps its 5 minutes.
  Evidence, each on a throwaway server of its own through test.sh's
  wrapper (`golem-server.mjs --deploy -- node scripts/progress.mjs`),
  its server log kept (`/Users/john/.tmp/t127/ev419.sh`):
  - control, watchdog 2 minutes: ten progress lines, `1008 kept in
    22198 ms` to `10000 kept in 319484 ms`, then every timers-pending
    check `ok`; the longest silence 70 s (golem-server.mjs's count).
  - mutant `no-progress` (the progress line removed), watchdog 2
    minutes: `not ok - timers-pending: no progress for 2 min (no ok,
    not ok or # line since 2026-12-31T09:19:06.704Z): stopped as
    hung`. So the watchdog still stops a keep that says nothing.

  Closed by its landing, whose full suite must pass timers-pending in
  the pool part by its own line; with the close, 419's exception in
  `parts-judge-ex.py` ends (decision 1030).
