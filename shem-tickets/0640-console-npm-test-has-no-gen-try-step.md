---
id: 640
title: "Console: npm test has no gen-try step, so a finally around a yield* in its tests lands unflagged"
state: open
kind: test
area: [console, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Decision 1083 says the gen-try gate "is the first step of each
package's `npm test`". It is in core's, Cluster's and Cloudflare's
`test:steps`, and Golem's `test.sh` runs it. The Console's `npm test`
is `node test/run.mjs`, and neither it nor `test/run.mjs` runs the
gate. So a `finally` around a `yield*` in the Console's tests lands
unflagged. Ticket 221's did, at `test/integration/events.test.ts`
(ticket 639, which fixed it). The landing rule says to run the gate "in
the form that package's npm test runs it", and the Console's runs none.

## To do

- Make the gen-try gate the Console's first test step, in the form the
  other packages run it (`node ../shem/test/gen-try-gate.mjs` from its
  folder). Check that a planted `finally` around a `yield*` fails it.
- Decide whether `--changed` runs it for a test-file change. It costs
  under a second.

## Log

- 2027-01-02: filed by agent-ae3e45c1ff0b4a32a, from ticket 639: why no
  landing caught its site.
