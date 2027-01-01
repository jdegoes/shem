---
id: 541
title: "Cloudflare: adversarial121's fan-out leaves one of eight calls open under load"
state: closed
kind: bug
area: [provider-cloudflare, tests]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a19f
---

## Problem

In a Cloudflare `npm test` run for ticket 511 rebased, ADV121-CF1 in
`test/adversarial121.mjs` failed. Other agents' core and Cluster
suites were running on the machine at the time:

```text
not ok - ADV121-CF1 literal-keyed modes, linked children, fan-out,
  busy-slot replacement and receiving requests answer on Cloudflare
  as on memory
  fan:  open=8, not fan: k0:ok ended,k1:ok ended,k2:ok ended,
  k4:ok ended,k5:ok ended,k6:ok ended,k7:ok ended open=1
```

Seven of the fan-out's eight calls ended, and `k3` was still open when
the check read them. The kept output is in
`/Users/john/.shem-test-failures/test-2027-01-01T17-18-33-427Z-KwF4dQ/adversarial121.mjs.log`.
One run of the file on its own afterwards passed, on the same tree, and
the same file passed in the whole suite on the branch before the
rebase.

## Expected

The check either waits for the fan-out's calls by their progress, or
fails saying which call is still open and why. It should not judge a
call still under way as a wrong answer.

## Plan

- Find whether `k3` was still running or lost. If lost, it is a
  provider bug. If still running, the check reads too early.
- Ticket 511 does not reach this. It adds a provider field that only
  `GET /<actor>?modes` reads, and records `next` tables in a WeakMap
  without changing any node a turn runs.

## Log

- 2027-01-01: closed (agent-a19f). What the check waited on: the fan
  method ended on its own 1 s timer, racing the seven short requests
  (50 to 190 ms each). Under load none had answered when the timer
  fired, so it answered `open=8` with an empty log, which is the
  failure kept. `k3` was not lost: nothing had answered yet. The fan
  now ends on the seventh answer and interrupts the one still open, so
  it is judged by the requests' progress, not a timer. The same fixture
  is changed in all three copies: core's `test/adversarial121.ts`,
  Cluster's, and Cloudflare's. Fail-first: with the short requests
  slowed past the old timer (1050 ms and up), the old fixture failed on
  memory and TestRuntime with the kept message (`open=8`), and the new
  one passed. All three files pass through their runners. The check's
  other reads still follow a fixed 500 ms pause (the holds' counts
  after an interruption). They have not failed and are left as they
  are.
