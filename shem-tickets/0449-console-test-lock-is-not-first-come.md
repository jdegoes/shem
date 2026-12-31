---
id: 449
title: "Console: the test lock is not first come, first served, so a queued run can starve"
state: closed
kind: test
area: [console, tests]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

Under the shared lock (ticket 446), ticket 208's full run waited 75 min
and never started. The lock went to PIDs 76810, 52256 and then 7598, in
that order, all of which asked after 208's run did. The last was the
lead's own chain, which released the lock at the end of `npm test` and
took it again for `npm run properties`.

`test/run.mjs` waits by retrying `acquire` once a second
(`code/shem/test/lock.mjs`). Whichever retry comes first after a
release wins. A runner that re-acquires at once, as any chain of `npm
test` then `npm run properties` does, always wins.

## Expected

The lock goes to waiters in the order they asked, a chain included: a
run that releases and asks again goes to the back of the queue.

## Plan

- The runner joins a queue in the lock's folder before it waits: one
  file per waiter, named by its arrival time and PID. It takes the lock
  only when its file is first among the live waiters'. A dead waiter's
  file is skipped and removed. Each entry carries its PID and the
  process's start time; the head is dropped when `kill -0` fails or the
  PID now names a process started at another time (a reused PID), so
  one killed run never blocks the queue.
- Only the console runner's wait changes; `lock.mjs`'s `acquire` keeps
  its contract for every other package.

## Done when

- **Unit**: three waiters that ask in a known order get the lock in
  that order, even when the holder releases and asks again at once. A
  planted twin that retries without the queue lets the re-asker win,
  and fails the case. A planted dead head (a PID no process has, and one
  reused by a process with another start time) is passed by the next
  live waiter within one poll.
- Under decision 1126 (a runner change): every tier, once.

## Log

- 2026-12-31: filed by the console's lead from 208's agent's report.
  Until it lands, the lead starts no chained run while another agent's
  run is waiting.
- 2026-12-31: the coordinator added dead-head skipping, by PID and start
  time, with its unit case.
- 2026-12-31: built on console-fair-lock, from 446's branch:
  `test/lock-queue.mjs`, which the runner joins before it waits. Unit
  `test/unit/lock-queue.test.ts` passes 4 of 4. Its planted newest-first
  twin hands the lock to the re-asker. A dead head and a reused-PID
  head are passed in one look, and a real waiter, once killed, no longer
  blocks the queue.
- 2026-12-31: one full run on console-fair-lock at ca35502a5, the train of
  tickets 449 and 450 (decision 1126: a runner change runs everything). `npm
  test` exited 0 on every tier (unit, integration, web, tui, parity,
  acceptance), the tui tier with ticket 450's wait. `npm run properties`
  exited 0 on all eight tiers. The golem actor detail server log is in
  `code/shem-console/evidence/train-449-450/`. The properties step lost the
  lock three times at a release to runners from before this ticket, which poll
  rather than queue; the other agents then held their waiting runs so it could
  start. Closed. Branches gain the queue when they merge main.
