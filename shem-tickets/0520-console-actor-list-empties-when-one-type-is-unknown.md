---
id: 520
title: "Console: one type the server lacks empties the whole actor list"
state: closed
kind: bug
area: [console]
assignee: console-actor-list-per-type-520
created: 2027-01-01
updated: 2027-01-01
decisions: [1266]
resolution: fixed
closed_by: console-actor-list-per-type-520
---

## Problem

The coordinator drove 207 on main ecc5ed55c with the walk's
capability stub. That connection lists the types `counter`, `cart` and
`support`, and the backing server has no `support`. The actor list
shows "0 actors" and `✗ no actor "support"`, and every sidebar count
shows "—", even though `counter` and `cart` exist and have actors
(screenshot `1280-modes.png` in the coordinator's scratchpad,
`v207-keep/`).

So one failing type fails the whole list read, not only its own part.

## Expected

The list degrades per type: it shows `counter`'s and `cart`'s actors
and counts, and names `support` as not served, with the server's words.
A type that fails never hides another type's actors.

## Done when

- Fail-first: an integration case with a connection whose types
  include one the server lacks. It fails on main, where the list is
  empty, and passes after the fix: the other types' actors and counts
  are listed, and the missing type is named as not served.
- A web walk and a TUI frame check the same case, since both draw the
  list.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`).

## Log

- 2027-01-01: filed by the console lead from the coordinator's drive
  of 207 on main ecc5ed55c.
- 2027-01-01: the cause. `LoadActors` (`src/core/actor-list.ts`) and
  `ActorCounts` (`src/core/frame.ts`) each read every type in one
  effect, so the first type's failure (404 `no actor "support"`)
  failed the whole read: the list's `FailedLoad`, and the counts'
  failure, which makes every sidebar count "—".
- 2027-01-01: fail-first, on main 70768d47f, through the runner
  (`--changed origin/main --tiers integration`, pid 3258, exit 1).
  Two cases in `test/integration/actors-list.test.ts` read over `shem
  dev`'s shop with a connection naming `support` too:
  - the list: `no whole-list failure: expected 'no actor "support"'
    to equal null`;
  - the counts: `Error: no actor "support"`.

  `evidence/ticket-520/fail-first-integration.txt`. The first fail-first
  run (pid 33332) stopped at the build: the cases named the fix's new
  fields, which tsc refused. The second (pid 93950) read the list's
  model from a view with none. Both were fixed before pid 3258's run.
- 2027-01-01: the fix (decision 1266). Each type is read on its own,
  and one that fails is kept with the server's words (`unread`, on the
  list's model and on the counts). The list, the sidebar and Overview
  name it, and only a read where every type fails fails whole.
  Covered by unit cases (`test/unit/actors-list.test.ts`), the two
  integration cases, a web walk (`actors-list.walk.ts`, over the
  walk's capability stub, as the coordinator drove it) and a TUI frame
  (`actors.frames.ts`, at 80×24 and 120×30).
- 2027-01-01: through the runner, `--changed origin/main` on main
  70768d47f: unit, integration, web, tui and parity all passed (pid
  21965, exit 0). `evidence/ticket-520/changed-run.runner.txt`. Two
  earlier runs failed on the new cases' own mistakes, and the fix
  stood:
  - pid 54811 asked the bare view's printed model for the page's
    line. The web walk checks the page.
  - pid 13652's walk read the line in the all-types list, which was
    hidden by then.

  The website's `npm test` passed too.
- 2027-01-01: rebased onto main 7e0055404, whose ticket 549 changed
  `walk.ts` and so reaches every walk. `--changed origin/main --tiers
  web` passed again (pid 13243, exit 0, web 150 s). Main's later
  commits, up to fe81f4c72, touch only tickets and the README. Closed:
  every Done-when item has run.
- 2027-01-01: the lead added one step, since the change reaches the
  Firefox and WebKit walks, integration (full) and web on Cluster,
  which run only under properties: `--properties --changed
  origin/main` on 65de35bff (pid 84033, exit 0). Every tier it chose
  passed: unit (full budgets), web timing, web on Firefox (281 s), web
  on WebKit (227 s), tui timing, integration (full), golem actor
  detail and web on Cluster. `evidence/ticket-520/properties.runner.txt`.
- 2027-01-01: rebased onto main eec17f7a8, which brought ticket 551
  (the Agent tab's spend, decision 1290) and Golem's 489 and 523.
  Only DECISIONS.md conflicted: both entries are kept, main's first.
  None of those changes reaches the actor list or the counts. The
  decision-numbers check did change, so `--changed origin/main --tiers
  unit` ran again and passed (pid 85482, exit 0).
