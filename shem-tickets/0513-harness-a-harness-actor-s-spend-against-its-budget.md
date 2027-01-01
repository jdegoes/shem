---
id: 513
title: "Harness: a harness actor's spend against its budget, where a reader can see it"
state: closed
kind: feature
area: [harness, http]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [496, 784, 1182]
resolution: fixed
closed_by: agent-a19f
---

## Problem

The console's Agent tab (ticket 207, C19, guide §4.15) should show a
harness actor's budget bar (`40 812 of 40 000`, rose when spent), and its
Interrupt dialog should name the running prompt's spend so far. The
spend is kept by the `Budget` service, not in the harness's state, so
`inspect` does not show it, and no route serves it.

So the Agent tab says on screen that the spend is not served (ticket
207's degraded state), and the Interrupt dialog names the spend as not
served.

## Expected

- A harness actor's spend and its limit readable without running a turn:
  in its inspected state, or by an inspection route behind the
  `inspection` verifier (decision 496).

## Plan

- Part of #187 (the umbrella). Serves ticket 207's Agent tab.
- Test files are proposed names: `code/shem/test/harness-spend.test.ts`.

## Done when

- The spend and limit are readable as above, tested; the guide and the
  website document it.
- Ticket 207's Agent tab draws the budget bar, and its Interrupt dialog
  names the spend (its `describe("spend")` lands).

## Log

- 2027-01-01: built (agent-a19f). A loop harness's `GET
  /<harness>/<key>` document has `spend`, `{"unit": "steps", "limit",
  "prompts": [{"handle", "steps"}]}`: each running prompt's model steps
  against its `maxSteps`, read from the snapshot by the reader
  `Harness.loop` declares, in `inspectedOf`, which every provider
  calls. `shem inspect` prints a `spend` line. The `Budget` service is
  shared across the process, so no harness's share of it is shown
  (decision 1182, provisional). Tests: `test/harness-spend.ts` (memory:
  prompts held at known steps by a latched model, the limit of a
  harness with its own `maxSteps`, the text line, a counter without
  the key), `test/properties/harness-spend.ts` (216 shapes with
  coverage), `test/harness-spend-mutants.mjs` (five mutants and a
  self-test; the mutants are the fail-first evidence), Cluster's
  `test/ticket513.ts` and Cloudflare's `test/ticket513-spend.mjs`
  (prompts held there and compared with memory; the Cloudflare check
  fails with the spend taken away), and Golem's `scripts/spend.mjs`.
  The Shem side is done; the budget bar that draws it is ticket 207's.
- 2027-01-01: closed (agent-a19f). Golem's live rows passed on a
  throwaway server under the suite and Golem locks: permissions.mjs,
  spend.mjs and modes.mjs, 8 ok, 0 not ok. The server log is kept at
  `/Users/john/.tmp/agent-a19-logs/evidence/512-513-golem-server.log.gz`
  and the run's output at
  `/Users/john/.tmp/agent-a19-logs/evidence/512-513-golem-live.log`.
  Core's npm test and properties passed at 24c426675 (1439 and 243).
