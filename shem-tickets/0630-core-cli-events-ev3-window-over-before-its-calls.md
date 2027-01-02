---
id: 630
title: "core: cli-events EV3 heard no line in main's full suite, its followers' 12 s window over before the calls were made"
state: open
kind: bug
area: [core, cli, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Main's full verdict for core (agent-459, at 11b40c7f4, under core's
lock from 03:46 EST on 2027-01-02, beside Cloudflare's verdict and
Cluster's suite). No open ticket held it.

`test/cli-events.ts`'s EV3 ("`<actor>` prints only that type's lines,
`<actor> <key>` only that actor's") failed: `shem events counter --url
<u> --for 12s` ended with code 0 and printed no line, where four were
expected (counter 0's and counter 1's invoke and end). EV1 and EV2
passed in the same run. The file ran 53.1 s, its longest silence
26.4 s.

EV3 starts its two followers with `--for 12s` and then makes three
calls, each a `shem call` CLI process (a ticker, counter 0, counter
1). Inference, not shown: under load the three CLI starts took the
followers' whole 12 s, so each window was over before its calls came.
That is a fixed wall bound where the check means an order. Ticket 595
moved EV1's and EV4's waits to the followers' `open`, not EV3's
window.

Kept in `code/shem/evidence/ticket-630/`: `cli-events.log.gz` (the
failure's output) and `suite-core-test.log.gz` (the suite's log).

## To do

- Judge EV3 by order: follow without a fixed window, and end the
  followers once the calls' ends are heard (or the calls are over),
  with a fail-first under a slowed CLI start and a mutant.

## Log

- 2027-01-02: filed by agent-459, from main's full core verdict.
