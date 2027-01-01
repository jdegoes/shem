---
id: 206
title: "Console web: the Invocations tab, sequence and waterfall (C8, C17)"
state: closed
kind: feature
area: [console-web]
assignee: agent (branch console-web-invocations)
created: 2026-12-27
updated: 2027-01-01
decisions: [784, 915, 916, 1230, 1250, 1251]
resolution: fixed
closed_by: null
---

## Problem

Invocations shows what an actor serves and the calls it holds, with a sequence
and a waterfall over one invocation (C17); a step opens its turn; `x` interrupts
(C31). Mock: `tabInvocations`.

## Expected

- The tab per G-UI §4.4.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #202. Step 2 of the map's "Order to build" for the tab, step 6 for
  sequence and waterfall (C17); cancel and interrupt from the tab are gains of
  step 7.
- Degraded state (marked on screen): until #247 lands `x` on a running
  invocation shows disabled with the reason; without #249 durations come from
  receipts only.
- Part of #187 (the umbrella). Terminal counterpart: #350.
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem).
- Gains with (works without, and adds what each brings when it lands): #216
  (Cancel, interrupt and restart), #247 (interrupt an invocation from outside),
  #249 (richer events), #241 (the turn journal on every provider, its format
  settled).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  34, 46, 47.
- Map items: C17 (`research/console-functionality.md`).
- Guide sections: "Invocations tab (§4.4)"; "4.4 Invocations (C8, C17, C31)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-28-invocations.png`,
  `web-157-invocations-durations.png`, `web-293-invocations-sequence-steps.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/invocations.test.ts`: Story tests of served and held
  calls, the sequence and the waterfall over one invocation, a step opening its
  turn.
- **Integration:** `test/integration/invocations.test.ts`, against #331's
  throwaway `shem dev` SQLite app with the sample shop: the tab's calls match
  `shem calls`, and the waterfall's steps match the receipts' times. Degraded:
  `x` on a running invocation is disabled with its reason, and durations come
  from receipts only, said. Gains: `describe("cancel")` lands with #216,
  `describe("interrupt")` with #247, `describe("durations")` with #249.
- **System:** `test/system/web/invocations.walk.ts`: Playwright opens a step's
  turn and sees `x` disabled with its reason; its `describe("interrupt")` block,
  landing with #216 and #247, interrupts from the tab. Use cases 34, 46 and 47
  are run end to end by #269; parity with #350 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: taken (branch console-web-invocations, decisions 1250 to
  1259). The frame case in `test/unit/invocations.test.ts` fails first
  on main: on Invocations with a running invocation the footer offers
  `1-8`, `9`, `R`, `y` and `esc`, and no `x` shown disabled.
- 2026-12-31: built. `InvocationsLogic` (`src/core/invocations.ts`)
  reads `GET /?calls` through the client's new `calls`, as `shem calls
  <actor> <key> --state all` lists them, beside inspect's serving and
  held calls. Enter shows one invocation's sequence and puts the keys
  on its steps; Enter on a step opens the receiving actor's History;
  `v` its times, a waterfall within a minute, Durations past it
  (decision 1250). `x` shows disabled with its reason until #247; the
  times are the receipt's until #249; a step opens History, not its
  turn, until #241; the tab says all three (decision 1251). The web's
  key-hints and status-settled walks cover the tab. A running
  invocation is played by the capability stub in the integration test
  and the walk, since the shop's and the gated app's methods end within
  their turn.
- 2027-01-01: fail first, each new test against main 892c5194b in a
  detached worktree, from `code/shem-console`:
  - `npx vitest run --project unit test/unit/invocations.test.ts`:
    `Cannot find module '../../src/core/invocations.ts'`; the frame
    case alone (as a probe without that import) fails with `expected
    [["1-8",false],["9",false],["R",false],["y",false],["esc",false]]
    to deep include ['x', true]`.
  - `npx vitest run --project integration
    test/integration/invocations.test.ts`: 3 failed, 4 todo, with
    `never the invocations drawn: []`, `never the receipts drawn: []`
    and `never the running invocation drawn: ["0:h-running"]`.
  - `npx vitest run --project web test/system/web/invocations.walk.ts`:
    `TimeoutError: locator.waitFor: Timeout 20000ms exceeded`, waiting
    for `[data-row="h-running"]`.
- 2027-01-01: the tiers, by decision 1126: the change reaches
  `src/core` and `src/web`, so all run. On main 892c5194b, `node
  test/run.mjs --changed origin/main` chose unit, integration, web, tui
  and parity (no acceptance test reaches the change) and exited 0:
  unit 560 passed; integration 152 passed, 7 skipped, 23 todo; web 108
  passed, 1 skipped, 4 todo; tui and parity (28 passed, 1 skipped)
  passed. `--properties --changed origin/main` chose every tier and
  exited 0: unit (full budgets) 750 passed, 1 skipped; web timing;
  Firefox and WebKit 108 passed, 2 skipped, 4 todo each; tui timing;
  integration (full) 185 passed, 2 skipped, 23 todo; golem actor
  detail; web on Cluster, 3 passed.
- 2027-01-01: rebased onto main 9fd98ad46. Main and 206 both changed
  `src/core/copy.ts`, `src/web/style.ts`,
  `test/unit/decision-numbers.test.ts` and `test/unit/harness.ts`
  (decision 1051). `copy.ts` is in `src/core`, so `--changed
  origin/main` ran once more on the merged tree and exited 0: unit 566
  passed; integration 152 passed, 7 skipped, 23 todo; web 108 passed,
  1 skipped, 4 todo; tui and parity (28 passed, 1 skipped) passed. By
  the console lead's reading of 1051, properties was not run again:
  the run above is the browser, Cluster and full-budget evidence for
  206's own code, and main's side of the shared files passed its own
  properties when it landed.
- 2027-01-01: rebased onto main 133e17879, where ticket 439 had
  changed `src/web/style.ts` and `src/web/views.ts`, both 206's too:
  `--changed origin/main` ran on the merged tree (decision 1203) and
  exited 0: unit 573 passed; integration 152 passed, 7 skipped, 23
  todo; web 114 passed, 1 skipped, 4 todo; tui and parity (28 passed,
  1 skipped) passed. Main's later commits share only `DECISIONS.md`
  and `README.md` with 206. Closed.
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53157837809 on jdegoes/shem 73a0268, the first green
  run at or after this ticket's sync 9328f90, all 8 jobs green.
