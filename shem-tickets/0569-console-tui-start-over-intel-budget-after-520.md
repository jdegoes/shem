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

- First, deterministically: an integration case over a server that
  counts requests runs the start path (`LoadActors` and `ActorCounts`)
  and asserts its round trips and its longest chain of requests, each
  waiting on the one before. Run it on main and on `a1cfbc215^`, and
  put both counts in the Log. If 520 lengthened the chain, that's the
  regression: read the types concurrently (or with one request, if the
  server has one), with the chain length asserted, and this ticket
  fixes it with that case as its fail-first.
- Only if the chain is unchanged: local phase timing of the start on
  main, against `a1cfbc215^`, the same five runs each, says whether
  anything else added time to the first frame.
- The next three Console runs' Intel start medians are in the Log. If
  they're under 2 500 ms and 520 added nothing, the ticket closes as
  runner noise. If they're over it with no cost found, the budget goes
  to John as a decision, with these numbers.

## Log

- 2027-01-02: filed by the console lead from CI run 53220675998's
  Intel properties-rest red (job 164814174810). The medians above come
  from each run's properties-rest logs.
- 2027-01-02: the code read the coordinator asked for first, by the
  console lead. It is by reading, and the case above confirms it.
  - Before 520 and after it, `LoadActors` and `ActorCounts` read the
    types serially: `for (const type of types)`, with `yield*
    client.actors(...)` for each page. 520 wrapped each type's read in
    `Effect.result`, so a failing type no longer ends the loop. It
    added no request and no step to the chain. With every type
    answering, the requests and their order are the same as before:
    one chain of one list page per type, then one count page per type.
  - The timing test's server is the local firehose fixture
    (`--types counter,cart`), where a round trip is well under a
    millisecond. So even a chain of four can't account for the seconds
    Intel lost. Its start is spawn to first frame, with bun's module
    load included.
  - The other console or Shem source changes between the two synced
    runs (9f88fce is main 7e0055404, 3fc11ec is main 5aac9cf7c) are 551
    (actor-tabs, copy and domain) and 489 part 2a (Golem's
    `internal/host.ts`). Neither adds a request at start.
  - The serial per-type chain is older than 520. Against a remote
    server it costs one round trip per type, at start and at each
    reload. That's ticket 570, kept apart from this one.
