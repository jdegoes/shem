---
id: 322
title: "Golem: the pool part's agent sweep runs silent past the hang guard"
state: closed
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-29
updated: 2026-12-29
decisions: [876]
resolution: fixed
closed_by: agent
---

## Problem

Ticket 294's landing run s294b (2026-12-29, Golem parts setup, shared
and pool, log `/Users/john/.tmp/agent-a823-logs/t294/s294b/golem-parts.log`)
failed its pool part with `not ok - golem-server-hung: no progress for
8 min (since 2026-12-29T18:45:56.711Z), between checks: stopped as
hung`. Every check of the part had passed (90 ok, 1 not ok, 2 skipped),
the last `agent-types`, which counted 632 agents the run made. What ran
next was test.sh's sweep, `scripts/run-agents.mjs sweep`, which deletes
them and prints nothing until it is done. The server's last log lines,
up to the stop, were steady `get_metadata` calls answered in 25 to 55
ms: it was not stuck. The failed run is kept at
`/private/tmp/shem-golem-failed/2026-12-29T18-54-12-310Z-84081`.

Earlier pool runs swept 367 agents with the command silent at most
204 s. This one had 632. The sweep deletes 16 at a time, each DELETE
bounded at 30 s, for up to five looks 10 s apart, so its own bound is
far past the 8 minutes of silence the harness takes for a hang
(inference from the code, not yet measured: 40 batches here, 480 s of
silence, about 12 s a batch).

## Expected

No step of a run is taken for hung while it does what it must, and no
step does work that buys nothing.

## Resolution

The sweep was questioned first (the coordinator, 2026-12-29): every
server a test run uses is its own, made by `scripts/golem-server.mjs`
in a new directory under `/private/tmp` and thrown away with its data
at the end, so deleting each agent by name kept nothing off a server
that stays. What the sweep asserted is kept, as a listing (admin use,
which tests may make), not as deletes: `scripts/run-agents.mjs seen`
lists this app's agents once through Golem's REST API (the paged
`workers/find` of each component, `precise`) and fails unless it finds
agents the run made, those the run is known to have made among them (a look that
cannot see agents is a failure, never a clean run), and each
component's 16 senders, none missing and none more (no sender leak).
test.sh ends with `run-agents-seen`; its early-exit sweep and the
signal traps that only served it are gone; `scripts/swept.sh` is
`scripts/seen.sh`, the property servers' look in `npm run
test:parallel`. The listing replaces the read of Golem's data
directory, every oplog layer of each agent, that the sweep and
`agent-types` made: Golem's on-disk layout is internal and can change
without a word, and its listing is its own scan of the same layers (the
coordinator, 2026-12-29). The look is one listing, and prints its line
at once. No DELETE is made, so none was measured, and nothing is
reported to John (decision 876).

## Log

- 2026-12-29: filed from s294b's hold (ticket 294's landing), its other
  failure, DR-10, being ticket 287's (decision 874).
- 2026-12-29: fixed by dropping the deletes (decision 876), filed and
  fixed in one landing at priority 322; ticket 294 is relaunched after
  it.
