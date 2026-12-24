---
id: 10
title: "Storage grows for ever on Golem and Cluster"
state: closed
kind: bug
area: [provider-golem, provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 396, 398]
resolution: fixed
closed_by: 4417ea6, c87c464
---

## Problem

Golem leaves each call's helper agents behind (website
`providers/golem.md`, Limits); Cluster's store and message storage keep
what they hold for ever (`providers/cluster.md`, Limits).

## Expected

Finished work's storage is collected.

## Plan

Delete helper agents when their call ends; collect finished entries from
Cluster's store and message storage.

## Done when

Tests show the helper agents and finished entries gone; the Limits
bullets are removed.

## Log

- 2026-12-10: Golem part done (agent session on `code/shem-golem`); the
  Cluster part is another session's. Root cause: every call makes Golem
  agents (a `ShemCall` waiter, a `ShemInbox`, a function call's
  `ShemFunction` and `ShemFunctionInput`, and, found while fixing, each
  router request's own ephemeral `ShemHttp()[phantom]` agent: Golem keeps
  an ephemeral agent's record too, probed), and nothing deleted them.
  Golem has no host call that deletes an agent (`golem:api/host@1.5.0`
  has none), so `host` takes `cleanup` (Golem's REST API URL and a
  token; `cleanupFromEnv` reads `SHEM_GOLEM_API_URL` and
  `SHEM_GOLEM_API_TOKEN`), and an ephemeral `ShemReaper` agent deletes a
  call's helpers (`DELETE /v1/components/{id}/workers/{agent}`) two
  seconds after the call ends, then itself. The worker deletes itself and
  its input agent once answered, the waiter itself and its inbox, the
  router its own agent (when its request's scope closes) and its inbox
  (when it has the end, or, its caller gone, once the invocation is
  interrupted). `test.sh`'s `helpers-deleted` checks, through the REST
  API, that a waiter, a function's worker and input agents (a receiving
  function's too), an inbox read by a waiter, one read by the router, and
  one whose caller went away are gone; it failed before. The router's and
  reaper's own agents were checked by hand (gone within seconds). The
  Limits bullet on the website's `providers/golem.md` is removed, and
  the known-bugs line now names Cluster only.
- 2026-12-10: Cluster part fixed. A `ShemCall` record goes once its
  caller has the end or interrupted the call (`Done`), or, its caller's
  provider having stopped, once the end comes; a submitted call's record
  stays, for its receipt. Creation marks go once the actor is saved.
  Each runner deletes processed messages and their replies older than
  `retention` (default an hour). `test/ticket10.ts` (both checks) and the
  tightened `properties-bookkeeping.ts` failed before. The Golem part is
  another session's.
- 2026-12-19: `test/ticket10.ts`'s message check counted the messages
  20 calls left under 500 ms retention, a race with the collector's
  125 ms sweep on a loaded machine. Now time is a parameter: the
  collector's body is `collectOnce(db, now, retention)` (decision 639),
  and the check runs one collection at a time it chooses, cut by
  snowflake time between the 20 calls and one more. Past retention the
  messages and their replies go, within it they stay, and a call
  triggered an hour on stays unprocessed. A separate check shows the
  runner's schedule runs collections. Four mutants: retention ignored,
  a delete of nothing, a delete of unprocessed messages, and the
  schedule never started (ticket 32). A fourth check holds the
  runner's own SQL client in a transaction: a collection then answers
  "transaction" and deletes nothing, and is made once it commits
  (mutant: the guard removed, which rolls back the runner's
  transaction).
