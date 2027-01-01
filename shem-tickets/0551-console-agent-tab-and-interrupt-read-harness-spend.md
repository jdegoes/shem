---
id: 551
title: "Console: the Agent tab and the Interrupt dialog read a loop harness's step spend from inspect (ticket 513)"
state: open
kind: feature
area: [console, console-web, console-tui]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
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
