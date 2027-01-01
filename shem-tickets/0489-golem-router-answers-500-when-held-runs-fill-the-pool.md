---
id: 489
title: "Golem: the router answered 500 \"the router failed\" in function-table runs whose earlier checks left runs held"
state: open
kind: bug
area: [provider-golem]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 118's F4 records the exact sets of Golem's function-table mutants
(`scripts/function-table-mutants.mjs`), each on a throwaway server. In
two mutated runs GFT14, the last check, failed on a call through the
router: `http://shem.localhost:<port>/shem answered 500:
{"defect":"the router failed"}`:

- refusal-sent, take A:
  `/Users/john/.tmp/t126-logs/f4-sets/A/refusal-sent.out`, server log
  `refusal-sent-server.log.gz` beside it;
- left-goes-on, take C:
  `/Users/john/.tmp/t126-logs/f4-sets/C/left-goes-on.out`, server log
  `left-goes-on-server.log.gz` beside it.

The same mutants' other runs passed GFT14, and every control passed it.
In those runs, earlier checks had failed under the mutant without
letting their held runs go (`hold: true`, each waiting on its `-go`
note), so each held run kept its pooled worker. That the held runs used
up the pool, and that this is what the router met, is inferred, not
shown. The router's cause (`failed500`, kept in `ShemLog("router")`)
was on the server, and it went with the server. F4's
`scripts/function-table.mjs` now prints the router's kept failures
when a run fails.

A 500 is the router's answer to a defect of its own. A call that finds
the pool full must hear a typed refusal (`Unavailable`) or wait its
turn, never a 500.

## Expected

With every pooled worker held by a run, a new call through the router
waits for a worker within its bound, or is refused typed, as the pool's
exhaustion is elsewhere (`exhaustedIn`, `unavailableResponse`). It
never answers 500.

## Plan

- Reproduce it on purpose, under the suite lock: hold every pooled
  worker of a component (a held run per worker, `ftsafe` with `hold`),
  then call through the router, keeping the server log and the
  router's `/~log`.
- Name the cause from the router's kept failure, fix it where the pool's
  exhaustion escapes as a defect, and add the check with its mutant.

## Done when

- The reproduction gives a typed refusal or a wait, never a 500, checked
  by a live test with its fail-first mutant.
