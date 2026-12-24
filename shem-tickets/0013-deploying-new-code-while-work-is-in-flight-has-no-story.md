---
id: 13
title: "Deploying new code while work is in flight has no story"
state: in-progress
kind: feature
area: [core, docs, website, tests, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: main-18
created: 2026-12-10
updated: 2026-12-17
decisions: [409]
resolution: null
closed_by: null
---

## Problem

Neither the guide nor the website says what happens to open invocations
and stored snapshots when actor or function code changes (Schemas,
handlers). Every reader in the market research and cold reads asked
about it.

## Expected

A documented, tested story: what survives a deploy, how a snapshot whose
Schema changed is read, and how in-flight calls are handled.

## Plan

Design first (semantics), then implement and test on every provider.

## Done when

The guide and website document it, with tests on each provider.

## Log

- 2026-12-10: A case for this ticket (decision 400): on Effect Cluster a
  call's record is now opened by its caller before the invocation is
  sent, and an element finding no record is dropped. A non-submitted call
  in flight while runners move from the previous version to this one has
  no record, so its later elements would be dropped.
- 2026-12-10: A case for this ticket (decision 407): Golem keeps an agent
  on the code revision it was created with. Ticket 26's fix (a router
  call's end goes to its inbox, not to the router's promise) holds for
  every actor agent created by the new code; an agent created before it
  still completes the router's promise and can hang as ticket 26 did,
  until it is updated to the new revision.
- 2026-12-11: John agreed a tentative design (decision 409): newest code
  wins; old state and pending requests must decode under the new Schemas,
  failing loudly; a removed method fails its callers; old and new code
  interoperate during a Cluster rollout. Research on moving Golem agents
  to new revisions: `research/shem-deploys-golem-updates.md` (a deploy
  step updating each agent, decision 408's router check as a backstop,
  the state Schema decoded at snapshot load). Not yet implemented.
- 2026-12-15: Implemented on every provider (the agent, extending
  decision 409; for John to confirm). Snapshots carry a fingerprint of
  their Schemas, and one written by other code is decoded strictly. An
  actor whose snapshot does not decode is not hosted, its snapshot kept:
  its open invocations' callers and later calls hear `Unavailable`
  (extension 4: the tagged defect `ShemProvider.remote` already uses, so
  E is unchanged). A removed method's open invocation ends `Unavailable`
  when its actor is next hosted, as does a new call of it (404 over
  HTTP). An argument, element or end that does not decode ends its call
  `Unavailable` (extension 6). Cluster runners refuse to start beside a
  live runner of another Shem protocol (`ProtocolMismatch`, extension 9).
  Golem's deploy gains step 5 (`scripts/update-agents.mjs`), which moves
  every actor agent to the new revision. Tests on each provider (a deploy
  with an open call, a compatible and an incompatible Schema change, a
  removed method, Cluster's rolling runners, and the deploy property, 112
  cases on memory and SQLite, 56 on Cluster and Cloudflare); the guide's
  Deploys section and the website's Deploys page. On a throwaway Golem
  server, `scripts/deploys.mjs` passes (DG1 to DG4, each deploy's step 5
  moving every actor agent), and so does `deploy-check` with step 5 in
  every deploy. Open until John confirms the decision.
- 2026-12-15: Reassigned to the Shem refactor session by John
  (2026-12-15), via docs-0e.
- 2026-12-15: After docs-0e's review: `npm run deploy --
  --skip-agent-updates` (or `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`) skips
  Golem's agent-update step, so it can be turned off; tests of how Golem
  moves agents (an interrupted actor's queued update before its next
  message and before its scheduled call, a running function call left on
  its code, a kept `triggerAt` call, the permission card, 40 actors moved,
  the skip flag: DG5 to DG11 in `scripts/deploys.mjs`). Open question: old
  Golem helper agents (wakers) of another Shem version are not refused, as
  Cluster's protocol guard refuses old runners.
- 2026-12-15: Answered: Golem's helper wires carry `PROTOCOL`, and an
  actor refuses one of another protocol, acting on nothing of it, and
  says so; its own timers are armed again (DG12, failing on a mutant).
  The delivery property's hang is explained and fixed: a dead runner's
  late write re-froze the shared gate, so `die` is idempotent, and a
  watchdog fails a run that stops progressing.
- 2026-12-15: After an independent judge's review, four fixes:
  `Unavailable`'s reason is a closed tagged union, with a separate
  `ran` flag (the same reason comes for a call that did not run and for
  an invocation that did), and the retry law is in the guide and on the
  website. Every provider gives the same pair, and the deploy tests
  check both. Cluster's protocol guard is one record of per-runner marks
  changed only by the store's atomic compare and set (`Store.swap`, new,
  on the memory and SQLite stores), with liveness judged by each
  reader's own clock. A runner that stops removes only its own mark, a
  store without `swap` is refused, and a runner taken as gone beside
  another protocol stops (C9 to C12, each failing on a mutant). Golem's
  actors refuse, not drop, another protocol's helper wires. Golem's
  router no longer serves an agent behind it when the current
  deployment cannot be read: it reads again, then refuses with
  `Unavailable` `NotMoved`, not run (DG13). The judge's alternative, a
  deploy-recorded revision, cannot stand in for that read, because Golem
  switches the current deployment itself (Shem's own switch back, and
  Golem's rollback, which `move-guard.mjs` checks).
  `deploy-disconnect-prompt` now derives its bound from the lag measured
  in the same run.
- 2026-12-17: ticket 32's A.3 removed `ShemWaker("fn:<handle>")`, DG9's
  anchor: a function call kept for later is now its timed worker,
  `ShemFunction("ft-<timer id>")`, made when it is kept (decision 504).
  DG9 finds that worker instead (the timer id is in the reference
  `triggerAt` answers); ticket 32's deploys.mjs DG9 checks it is on the
  new revision after the deploy.
