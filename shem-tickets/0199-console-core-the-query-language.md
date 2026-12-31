---
id: 199
title: "Console core: the query language (C6)"
state: closed
kind: feature
area: [console, console-tui]
assignee: console-core-query
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916, 948]
resolution: fixed
closed_by: null
---

## Problem

One grammar for actors, calls, timers, events and jobs (`status:defect
type:order state.total>100`, `attempt:unanswered`, `handler:pay
attempt.version:v14 error~"…"`), with completion and a canonical text (used by
saved views, job ids and the agent). It exists only as the mock's `parseQuery`
and `completion`.

## Expected

- The grammar in core with its canonical form, completion, and errors that point
  at the token; evaluated by the provider where S10 serves the filter, otherwise
  over one page, saying which.
- A runner field, so Runners can open a runner's actors.
- Host-free, in the core: both Effect UI hosts use the same parser, completion
  and canonical text.

## Plan

- After #190; #200 and every list need it. Step 2 of the map's "Order to build".
- Degraded state (marked on screen): where S10 (#251) is missing it evaluates
  over one page and says so.
- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue).
- Map items: C6 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-10-actors-completion.png`,
  `web-11-actors-parse-error.png`, `web-195-query-unanswered.png`,
  `web-267-query-error.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/query.test.ts`: parse, print and complete every form G-UI
  and the use cases quote; errors point at the token;
  `test/unit/query.properties.test.ts` (`Story.check`: a short budget under `npm
  test`, the full one under `npm run properties`): over generated ASTs print
  then parse is the identity, and the canonical text is stable.
- **Integration:** `test/integration/query.test.ts`: each query evaluated over
  a page from #331's throwaway `shem dev` SQLite app with the sample shop equals
  the same filter applied to `shem actors`. Degraded: without S10 it runs over
  one page and says so. Gain: a `describe("served filter")` block, landing with
  #251, has the provider's filtered page equal the client-side one.
- **System:** `test/system/web/core-query.walk.ts` and
  `test/system/tui/core-query.frames.ts`, on #330's harness (`test/harness/`):
  type, complete and fix a query on each host, the error pointing at its token
  and the one-page note shown; #334 adds the pair as a parity scenario.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: built (decision 948). The grammar, printing, canonical text,
  completion and evaluation are `src/core/query.ts`; the query bar's Logic,
  its page read and its screen are `src/core/query-bar.ts`. Unit:
  `test/unit/query.test.ts` and `test/unit/query.properties.test.ts`
  (generators by class in `test/unit/generators.ts`). Integration:
  `test/integration/query.test.ts` over the shop; its `served filter` block
  is `it.todo` until #251. System: `test/system/web/core-query.walk.ts` and
  `test/system/tui/core-query.frames.ts` on the harness, the walk shared in
  `test/system/core-query.ts`; #334 adds the pair as a parity scenario.
- 2026-12-31: reopened by the audit of closed console tickets. The
  Done when's "#334 adds the pair as a parity scenario" was never built:
  `test/system/parity.test.ts` has no query scenario. It closes when the
  pair is a parity scenario.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket's code in
  it; the website's `npm test` passed on main at 683993d8d (42 pages and
  llms.txt, 0 broken links), so this ticket's docs build and link. (Still open
  for its parity scenario.)
- 2026-12-31: closed. The pair is a parity scenario:
  `test/system/parity.test.ts`'s `describe("parity: the query language
  (#199)")` opens the harness's QueryBar at the same queries
  (`QUERY_PAIR` in `test/system/core-query.ts`: one that matches, one that
  matches nothing, one malformed) in the real web UI and the real TUI, and
  compares the rows matched by actor key, the error and the caret under
  its token, the count, the one-page note and the placeholder
  (`queryDifferences`). The harness's rows now carry each actor's key. It
  fails on two planted mismatches on the web: the caret moved off its
  token, and a matched row's turn drawn as 999.
