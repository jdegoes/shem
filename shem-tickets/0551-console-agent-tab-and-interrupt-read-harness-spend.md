---
id: 551
title: "Console: the Agent tab and the Interrupt dialog read a loop harness's step spend from inspect (ticket 513)"
state: closed
kind: feature
area: [console, console-web, console-tui]
assignee: console-spend-551
created: 2027-01-01
updated: 2027-01-01
decisions: [1182, 1290]
resolution: fixed
closed_by: null
---

## Problem

Ticket 207 drew the web Agent tab's budget through `LoadSpend`
(`src/core/actor-tabs.ts`), which answers `Unserved` with ticket 513
today. The Interrupt dialog's SPEND row (`src/core/dialogs.ts`) says
"not served (#513)". Ticket 513 landed on main 83cda5fa4 (Shem
b4c25c8). Inspect of a loop harness now carries `spend: {unit:
"steps", limit, prompts: [{handle, steps}]}`, one entry per running
prompt under its serving handle, and `prompts: []` when the harness is
idle. Other actors have no `spend` key. The shared Budget service is
not shown (decision 1182, provisional).

## Expected

- `LoadSpend` reads `spend` from the actor's inspect through the core
  client.
- The web Agent tab's budget bar is steps out of the limit, one per
  running prompt, named by its handle. An idle harness says no prompt
  is running.
- The Interrupt dialog's SPEND row shows the running prompt's steps out
  of the limit in place of "not served (#513)".
- No `spend` key means the actor is not a loop harness. The tab and the
  dialog say "no step budget", not "not served".
- The terminal's Agent tab (ticket 351) uses the same core reader when
  it is built. If 351 is not built when this lands, hand it the reader,
  and say so in 351's Log.

## Done when

- Fail-first:
  - a unit case over the reader against a stub inspect (one running
    prompt, two, `prompts: []`, and no `spend` key) fails on main,
    where the reader answers `Unserved`;
  - a unit case over the dialog's SPEND row for the same answers fails
    on main;
  - an integration case against a real loop harness, if the sample apps
    have one, fails on main. If none has, say so in the Log, and the
    stub cases stand alone.
- A web walk at 1280 and 760 draws the budget bar and the dialog's
  SPEND row, with layout-checks.ts holding.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The Shem guide, the website's CLI guide and DECISIONS say what
  the Agent tab and the Interrupt dialog now show.

## Log

- 2027-01-01: filed by the console lead when ticket 513 landed (main
  83cda5fa4), as the coordinator asked, in the shape of ticket 543.
- 2027-01-01: Shem 513 is closed on main 275a6822f, with Golem's live
  rows passing (main-18, via the coordinator). So the integration case
  runs against a live Golem loop harness through the package's
  throwaway server, if the sample apps have one, not only the stub. The
  stub stays, for the idle, two-prompt and no-`spend` cases.
- 2027-01-01: taken on branch `console-spend-551`. `LoadSpend` reads
  `spend` from the actor's `inspect` through the core client and
  answers `Steps` or `NoBudget`, keyed to the detail's turn
  (decision 1290). `ActorDetail` decodes `spend`. The Agent tab draws
  a meter per running prompt, and the Interrupt dialog's Spend row
  shows the steps (`3 of 16 steps`, or each prompt's by its handle).
  An idle harness says `no prompt running, 16 steps each`, and no
  `spend` key says `no step budget`. Ticket 351 is not built, so the
  reader is handed to it in its Log.
- 2027-01-01: the sample apps' loop harness is shem-golem's `harness`
  (`Harness.loop`, maxSteps 16). Its model answers at once, so the
  live case reads it idle (`test/golem/actor-detail.test.ts`, the
  "golem actor detail" tier). The running, two-prompt and no-`spend`
  cases are the stub's (`test/unit/harness-spend.test.ts`,
  `test/integration/actor-tabs.test.ts`,
  `test/system/web/actor-tabs.walk.ts`).
- 2027-01-01: no live mid-run read. shem-golem's harness model is
  `Model.scripted` (`src/main.ts`): no LLM and no provider key, but
  it answers at once, so a prompt holds no step long enough to read.
  Holding one needs a latched model in shem-golem's app, a change
  outside this ticket. So the running cases stay stubbed.
- 2027-01-01: fail-first. The changed tests alone, with no code, on
  origin/main 7e0055404 in a separate worktree, through the runner:
  - `--changed origin/main`, exit 1, stopped at unit: 10 failed. For
    example, `LoadSpend` answered `{ _tag: 'Unserved', ticket: 513 }`,
    and the Spend row read `not served (#undefined)` where
    `no step budget` was expected.
  - `--changed origin/main --tiers integration,web`, exit 1, stopped
    at integration: `never the budget bar: []`.
  - `--changed origin/main --tiers web`, exit 1: both Agent cases of
    actor-tabs.walk (1280 and 760) failed at `the budget bars drawn`.
  - `--properties --changed origin/main --tiers "golem actor
    detail"`, exit 1: the loop harness read `not served (#513)` where
    `no prompt running, 16 steps each` was expected. The server log
    is kept at `/Users/john/.tmp/shem-console-golem/` (69478).
- 2027-01-01: on the fix, rebased on 7e0055404 (d7c0446ff):
  `--changed origin/main`, exit 0: unit 633, integration 165/11/31,
  web 131/1/4, tui, and parity 30/1. Then `--properties --changed
  origin/main`, exit 0: unit (full budgets), web timing, Firefox and
  WebKit (131/1/4 each), tui timing, integration (full) 175/1/31, golem
  actor detail (2, with the loop harness; its log is kept at
  `/Users/john/.tmp/shem-console-golem/`, 27339), and web on Cluster.
  The website's `npm test` gave exit 0.
- 2027-01-01: main moved to fe81f4c72 before the squash. Its commits
  change only tickets and README.md, so the runs stand (decision
  1203). Closed.
