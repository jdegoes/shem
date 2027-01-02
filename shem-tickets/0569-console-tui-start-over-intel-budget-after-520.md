---
id: 569
title: "Console tests: the TUI's median start is over its 2 500 ms Intel budget once"
state: open
kind: bug
area: [console, tui, tests, ci]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Console CI run 53220675998 (Shem 3fc11ec), properties-rest on
macos-15-intel, stopped at the tui timing tier:

```text
[timing] tui start: spawn to the list's first frame 3054, 3505, 3087,
  4623, 2042 ms (median 3087)
AssertionError: the median start 3087 ms is over 2500 ms
```

The budget there is 2 500 ms (decision 1022, ticket 418), against
1 500 ms everywhere else.

The start medians from `[timing] tui start` in the properties-rest jobs,
by run and runner:

| Run (Shem) | ubuntu-24.04 | ubuntu-24.04-arm | macos-15 | macos-15-intel |
| --- | --- | --- | --- | --- |
| 53197505276 (7d2fce6) | 518 | 590 | 679 | 1 247 |
| 53210128615 (9f88fce) | 522 | 613 | 636 | 1 739 |
| 53220675998 (3fc11ec) | 459 | 370 | 854 | 3 087 |

3fc11ec is the first of these runs with ticket 520, whose list reads
each type on its own at start, and with 551. The shift isn't uniform:
the Linux runners are faster on 3fc11ec, macos-15 is 34% slower and
Intel is 78% slower. Intel's five starts there spread from 2 042 to
4 623 ms, and its median had already risen from 1 247 to 1 739 ms
between two runs without 520. So this reads as the macOS VMs' load
more than a cost 520 added, but that's an inference, not measured.

## Expected

The TUI starts within its budget on every runner. A cost a landing
adds at start is found and named, not absorbed into a wider budget.

## Done when

- Local phase timing of the start on main, against main before 520
  (`a1cfbc215^`), the same five runs each, says whether 520 added time
  to the first frame. If it did, that cost is fixed under this ticket,
  with a fail-first.
- The next three Console runs' Intel start medians are in the Log. If
  they're under 2 500 ms and 520 added nothing, the ticket closes as
  runner noise. If they're over it with no cost found, the budget goes
  to John as a decision, with these numbers.

## Log

- 2027-01-02: filed by the console lead from CI run 53220675998's
  Intel properties-rest red (job 164814174810). The medians above come
  from each run's properties-rest logs.
