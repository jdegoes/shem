---
id: 640
title: "Console: npm test has no gen-try step, so a finally around a yield* in its tests lands unflagged"
state: closed
kind: test
area: [console, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: [1430]
resolution: "fixed: the gen-try gate is the first step of the Console's, Machines' and the website's npm test"
closed_by: agent-ae3e45c1ff0b4a32a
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
- 2027-01-02: every package's `npm test`, checked. The gate is already
  the first step in core's, Cluster's and Cloudflare's `test:steps`,
  and Golem's `test.sh` runs it (`src`). Three packages lacked it:
  - the Console (`node test/run.mjs`);
  - Machines (`test:steps` began with its build), whose tests hold
    Effect generators;
  - the website (`test:steps` began with its build). It has no Effect
    generators today, and the step keeps it so.
  `tool-composition` is not a Shem package (it is not in
  `jdegoes/shem`), so it is left out.
- 2027-01-02: fixed (decision 1430). Each now starts with the gate as
  core's providers run it (`node ../shem/test/gen-try-gate.mjs`). The
  gate is given the folders each package has: the Console's default
  (`src test`), Machines' `test` (it has no `src`, where the default
  fails, ENOENT), and the website's `src scripts`. The Console keeps
  its one command, the gate then `node test/run.mjs`, joined by `&&`,
  so `npm test -- --changed origin/main` still reaches the runner.
  Fail-first: a planted test file with a `finally` around a `yield*`
  made each package's `npm test` exit 1 at the gate, naming the file.
  In the Console nothing after the gate ran. Machines and the website
  run the rest of their steps, as `steps.mjs` does, and fail the
  summary. Evidence: `code/shem-console/evidence/ticket-640/plant.log.gz`.
- 2027-01-02: two things the rows found, fixed.
  - Machines' step crashed with its `node_modules` installed ("Cannot
    read properties of undefined (reading 'TS')"). The gate takes the
    TypeScript of the package it runs in, and Machines' is 7.0.2, the
    native one, with no compiler API in JavaScript. The fail-first above
    ran with no `node_modules` there, so the gate fell back to core's
    and hid this. The gate now uses the package's own TypeScript only if
    it has that API, and otherwise uses core's, saying so in one line:
    "# gen-try gate: this package's TypeScript 7.0.2 has no compiler
    API in JavaScript; core's 5.9.3 used". It fails if neither has it.
    Fail-first redone with Machines installed: the planted site is
    caught through the fallback (exit 1 at step 1, the fallback line
    printed, no TypeError), and once it is removed `npm test` passes.
    Evidence: `machines-typescript-7-crash.log.gz` (the crash),
    `plant-machines-installed.log.gz` and
    `machines-installed-clean.log.gz`.
  - The Console's unit tier pins its `test` script
    (`test/unit/test-scripts.test.ts`, ticket 335), which failed on the
    new one. The pin now expects the gate, then the tier runner.
  - `AGENTS.md` now says so: the website's `npm test` runs the gate
    first, and the gen-try landing row names each package's form.
