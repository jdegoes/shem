---
id: 630
title: "core: cli-events EV3 heard no line in main's full suite, its followers' 12 s window over before the calls were made"
state: closed
kind: bug
area: [core, cli, tests]
assignee: agent-459
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: "fixed (the check): EV3's followers end by their count of lines, not a 12 s window"
closed_by: agent-459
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

## Found (2027-01-02)

Shown by order, in a scratch copy of the build. With 13 s planted
before EV3's three calls (as a loaded machine's call processes start
late), the old EV3 failed as main's verdict did: both followers' 12 s
windows ended first, and the type's follower printed no lines. The
same delay in the new EV3 passed. The window was the cause: a wall
bound on the time three CLI processes take to start and call.

## Fix

EV3 (`test/cli-events.ts`) ends its followers by their count of lines,
not by a window: `counter --limit 4` and `counter <key> --limit 2`. The
calls go in order, a ticker's, then counter 0's, then counter 1's, so a
follower that let a line of another type or actor through prints it
within its count, and the check sees it.

Mutants of the command's filter, each in a scratch copy of the package
(`fail-first.txt`), each fail EV3 alone, right after EV2 passes:

- the actor not sent when no key is given: the type's follower printed
  the ticker's lines;
- the key not sent: the actor's follower printed counter 0's lines;
- the actor never sent: the server refused the key without its actor.

Unmutated, the copy passes all 12. Through the runner, `cli-events`
passed 12 of 12.

## Log

- 2027-01-02: filed by agent-459, from main's full core verdict.
- 2027-01-02: fixed and closed by agent-459. The cause, shown by a
  planted delay: the 12 s window ran out before the calls. EV3's
  followers now end by their count of lines.
- 2027-01-02: the fix's mutants, planted in scratch copies before, are
  a batch through runBatch in core's npm test:
  test/cli-events-scope-mutants.mjs (type-unsent, key-unsent,
  actor-unsent, each failing exactly EV3 and the checks after it;
  EV3's two asserts now say which follower printed what).
