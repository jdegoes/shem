---
id: 300
title: "cli-restart RESTART2 holds its call on a gate the test opens once the crash has landed, not on a 2.5 s nap"
state: closed
kind: test
area: [core, tests]
assignee: agent
created: 2026-12-28
updated: 2026-12-28
decisions: [1032]
resolution: fixed
closed_by: "(#300)"
---

## Problem

RESTART2 (`code/shem/test/cli-restart.ts`) failed in a landing verdict
on 2026-12-28 with "the call in flight: exit 3 (stderr [])", `0 !== 3`
(log kept in
`/Users/john/.shem-test-failures/test-2026-12-28T15-29-58-302Z-KQbgcd/cli-restart.log`).
It starts `shem call nap {"id":"b"} run id=b millis:=2500`, waits for
the call's turn through `shem inspect`, then runs `shem restart
--crash`, and expects the call to exit 3 with its idempotency key on
stderr. On a loaded machine the 2500 ms nap ended before the crash
landed, so the call exited 0. The check depended on the crash arriving
within a fixed window. Ticket 160 had seen the same failure on
2026-12-25 and planned a gate; this ticket builds it.

## Expected

The call cannot end before the crash, whatever the machine's load. The
crash still cuts it (exit 3, its key on stderr), and its work completes
exactly once after the restart, once the test opens the gate. No sleep
orders anything, and no bound is widened.

## Plan

- **The gate.** The restart app (`code/shem/test/cli-app-restart.ts`)
  gets a function, `gate`, that answers whether the file
  `$SHEM_RESTART_DB.hold-<id>` is absent. When the nap's timer fires,
  the nap asks `gate`. If the gate is open it marks. If it is held, it
  re-arms a 50 ms timer and asks again when that fires. The file is
  read in a function, so the actor's journal keeps its answer and a
  replay after the crash reads the journal, not the file. The handlers
  stay pure. A nap whose file was never made (RESTART1, RESTART4,
  RESTART5, RESTART8) asks once and marks, as before.
- **The test.** RESTART2 creates `hold-b` before the call, with
  `millis:=0`. It waits for the turn as before, then runs the crash. It
  checks by state that the crash landed: a new application started (the
  `starts()` counter, as RESTART1 does). It awaits the call and expects
  exit 3 with its key. It checks that nothing was marked while the gate
  was held. Only then does it remove `hold-b` and wait for the mark,
  once. While the file exists, the call can end only by the crash.
- **The mutant.** `test/cli-restart-mutants.mjs` holds one mutant,
  `gate-opened-first`. It removes `hold-b` before the crash and sends
  the crash only after the call has ended, which is the verdict's
  failure made certain. RESTART2 must catch it in its words, "the call
  in flight: exit 0". A self-test changes a message of RESTART10's and
  must be reported not caught. No exact set is on record ("recorded,
  not exact"); the landing verdict pastes the one it prints. The batch
  is added to core's `npm test` before `node test/run.mjs`.

## Done when

- RESTART2 waits on no time window, its gate opened only after the
  crash has landed and the call has ended, cut.
- The mutant batch is in core's `npm test` and its mutant is caught.
- Core's `npm test` passes in the landing verdict.

## Log

- 2026-12-28: built in `/Users/john/.tmp/t300`. `npx tsc -p .` and
  `npm run build` passed. One run of `node dist/test/cli-restart.js`
  passed every check, RESTART2 included. Both of the batch's edits were
  checked to apply once to the built `dist/test/cli-restart.js`. The
  batch itself, `npm test` and the exact set are left to the landing
  verdict. Ticket 160 is closed as fixed by this ticket.
- **Related:** decision 1032; tickets 72, 110 and 160.
