---
id: 569
title: "Console tests: the TUI's median start is over its 2 500 ms Intel budget once"
state: closed
kind: bug
area: [console, tui, tests, ci]
assignee: console agent (console-start-569)
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: runner noise
closed_by: console-close-569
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
- 2027-01-02: step 1, by the console agent. The case is
  `test/integration/start-chain.test.ts`. It runs `LoadActors` and
  `ActorCounts` at once, as the start does, through the HTTP client
  against a server that answers each listing after 40 ms and records
  when each request began and ended. Over three types it asserts 6
  round trips and a longest chain of 3, one listing per type for
  each reader, with the two readers overlapping. Through the runner
  (`--changed origin/main --tiers integration`), exit 0 on main
  62f520677 and exit 0 on `a1cfbc215^` (83fa69e4a), 2 of 2 on each.
  Both print `[569] round trips 6, longest chain 3`. 520 didn't
  lengthen the chain, so there's no fail-first fix here. Reading the
  types concurrently stays with ticket 570, which will change the
  chain this case asserts.
- 2027-01-02: step 2. The timing test now logs each start's phases,
  measured from spawn: the first byte written (bun, the modules and
  the renderer), the list's header drawn, and the list's first row.
  `--properties --tiers "tui timing"`, five starts each, exit 0 on
  both sides. On main: first byte 324, 319, 315, 311, 311 (median
  315); header median 361; first row 368, 365, 365, 360, 358 (median
  365). On `a1cfbc215^`: first byte median 322; header median 366;
  first row 398, 372, 363, 371, 356 (median 371). Nothing added time
  to the first frame. About 86% of a start is reaching the first
  byte, before any request. On this machine the list's read is about
  4 ms.
- 2027-01-02: step 3 waits on CI. The Console runs after 3fc11ec
  (53222955450, 53225716156, 53226441628 and 53226642003) were
  cancelled, and 53227006149 (c7d786b) is still running. The ticket
  stays in progress until three runs' Intel medians are in this Log.
- 2027-01-02: Intel median 1 of 3: run 53228409723 (jdegoes/shem
  fe980b9), properties-rest on macos-15-intel (job 164846093081),
  passed. `[timing] tui start: spawn to the list's first frame 1858,
  1809, 2256, 1711, 1909 ms (median 1858)`, under the 2 500 ms budget.
  Phases: first byte median 1598, header 1856, first row 1858 ms.
- 2027-01-02: Intel median 2 of 3: run 53240096095 (jdegoes/shem
  fde4edd), properties-rest on macos-15-intel (job 164878095580). Its
  tui timing tier passed: `[timing] tui start: spawn to the list's
  first frame 2234, 2108, 2656, 2266, 1983 ms (median 2234)`, under
  the 2 500 ms budget. Phases: first byte median 1871, header 2228,
  first row 2234 ms. The job was red later, in integration (ticket
  597), not in this tier.
- 2027-01-02: Intel median 3 of 3: run 53253993271 (jdegoes/shem
  939f686), properties-rest on macos-15-intel (job 164921514654),
  green. `[timing] tui start: spawn to the list's first frame 1913,
  2413, 2117, 1978, 1970 ms (median 1978)`, under the 2 500 ms budget.
  Phases: first byte median 1683, header 1974, first row 1978 ms. The
  three Intel medians are 1858, 2234 and 1978 ms.
- 2027-01-02: closed as runner noise, per Done when: 520 left the
  start's request chain unchanged (6 round trips, longest chain 3, on
  main and on `a1cfbc215^`), its phases are the same locally (median
  365 against 371 ms), and the next three Console runs' Intel medians,
  1858, 2234 and 1978 ms, are under the 2 500 ms budget. The budget
  stands; no decision for John.
