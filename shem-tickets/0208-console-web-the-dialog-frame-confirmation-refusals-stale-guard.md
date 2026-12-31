---
id: 208
title: "Console web: the dialog frame, confirmation, refusals, stale guard and copy as command (C37)"
state: closed
kind: feature
area: [console-web, console]
assignee: console-web-dialogs
created: 2026-12-27
updated: 2026-12-31
decisions: [750, 753, 755, 758, 762, 784, 915, 916, 1150, 1151, 1152, 1153, 1154, 1155, 1156]
resolution: fixed
closed_by: null
---

## Problem

Every write is a dialog with the same parts: what it acts on, the preview, the
reach (the functions it would call), the guard it states (the expected turn,
decision 758), "Reason" ("Reason (audit)" where the method's own argument is
`reason`), the confirmation G-UI's table sets per action and connection (button,
typed key's last five characters, typed count), the command and MCP call it
prints (C37, decisions 750, 753, 755), and on refusal a gold sentence with the
next action (decision 762). A dialog over stale data says "⚠ as of … · R
refresh" and `R` keeps what was typed; a 501 is not a refusal, and disables the
action on that connection. Mock: `dialogFor`, `dlg`, `dlgFields`,
`typedConfirm`, `refuse`.

## Expected

- One dialog frame every write uses, so confirmation, refusals and the stale
  guard cannot differ by dialog.
- A write dialog names the job its target belongs to, and says ⏸ held in its
  title on a held actor.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #190 and #194; every write dialog (#209 on) needs it. Step 2 of the
  map's "Order to build" (C37).
- Degraded state (marked on screen): until #256 and #267 land, a dialog prints
  the CLI command only and marks the MCP call "not served".
- Part of #187 (the umbrella). Terminal counterpart: #352.
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #194 (component library and themes).
- Gains with (works without, and adds what each brings when it lands): #256 (MCP
  tools for history, cancel, timers cancel and rollback), #267 (the `shem
  console` commands and their MCP tools).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  33, 58, 62.
- Map items: C37 (`research/console-functionality.md`).
- Guide sections: "Dialogs"; "Refusals (Dialogs)"; "Confirmation"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-14-actors-copy-link.png`,
  `web-50-copy-command-mcp.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/dialog-frame.test.ts`: Story tests of the frame's parts
  (target, preview, reach, guard, Reason, confirmation, printed command);
  (`Story.check`: a short budget under `npm test`, the full one under `npm run
  properties`) over G-UI's Confirmation table that each action and connection
  gets its confirmation; the stale note keeps typed text through `R`; a 501
  disables the action rather than refusing; `test/unit/printed-command.test.ts`:
  (`Story.check`: a short budget under `npm test`, the full one under `npm run
  properties`) over hostile keys (spaces, quotes, `$(…)`, backticks, newlines, a
  leading `-`), each printed command shell-quotes every value, so `sh -c` gets
  exactly the intended argv. Degraded: the MCP call is marked "not served".
  Decision 1151: for every action kind and connection where the
  expected-turn guard is not served, the confirm step carries the sentence
  that the write runs even if the actor has changed since the view, with the
  view's age; a planted twin that hides the sentence makes the case fail.
- **Integration:** `test/integration/dialog-frame.test.ts`, against #331's
  throwaway `shem dev` SQLite app, with today's write (an invoke): behind
  #331's capability stub, a write answered with a refusal body comes back as
  its refusal with its next actions (Open turn N, Preview again; decision 762)
  and is sent once; a 501 comes back unsupported, not refused. A wrong
  expected turn on a real Shem is an `it.todo` naming #242, whose operator
  writes carry the turn they expect (decision 1151). A
  `describe("dialog frame")` block in #331's
  `test/integration/commands.test.ts` runs the printed command as is, on a key
  with shell metacharacters, and it does the same write. Gains:
  `describe("mcp call")` lands with #256 and #267.
- **System:** `test/system/web/dialog-frame.walk.ts`: Playwright, keyboard
  only: the focus trap, each confirmation kind on local and production, the
  stale refresh, a 501, copy as command. Use cases 33, 58 and 62 are run end to
  end by #269; parity with #352 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: assigned to the console-web-dialogs branch (ticket
  221's agent), which numbers its decisions 1150 to 1159, each citing
  208 (decision 1150). It builds the dialog shell and the
  typed-confirmation field itself, on the tokens of ticket 194's first
  part (decision 924), and logs which of 194's components it took.
- 2026-12-31: the agent takes ticket 432 (221's findings) first, then
  208 (decision 1124).
- 2026-12-31: built. The core's `src/core/dialog-frame.ts`: G-UI's
  Confirmation table (`confirmationOf`, an unknown reach counting as
  reaching a function, decision 1152), the guard a write sends and,
  while Shem serves none (`GUARD_SERVED` empty until #242), the
  sentence that it runs even if the actor changed since the view, with
  the view's age (decision 1151, option (b); the client-side
  check-then-act guard passed over); the stale note and `R`
  (`FrameRead`, keeping what was typed; the view's age from Shem's last
  answer when the dialog opened, decision 1156); Reason (audit), which
  fills the argument's `reason` (decision 1154); copy as command
  (`CopyText`); the answer, sent once (`FrameWrite`): a refusal read
  from a `409 {"refused": …}` body (`Refusal` in domain.ts, provisional
  until #242) with Open turn N and Preview again, or a 501, unsupported,
  which turns the action off on its connection
  (`unsupportedWritesAtom`); and `frameScreen`, the text both hosts
  draw. A printed command puts `--` before a positional that starts
  with `-` (decision 1153, checked against the real CLI). The web's
  `src/web/dialog-view.ts` draws it as a modal `dialog`, with sentinels
  that keep `Tab` inside it, `Esc` its close, `Enter` its run, `R` and
  `y` while modal. Open turn N opens the actor's History, where turn N
  is listed (`ConsoleMessage.OpenedTurn`); the History tab cannot pin a
  turn yet.
- 2026-12-31: of 194's first part (decision 924) the frame takes the
  tokens (both themes' colours, the type scale, spacing, radii, the
  focus ring), the key cap (`kbd`), the stylesheet's `.btn`, `.sr` and
  status classes, and the fills the tokens test holds at AA. It builds
  the dialog shell (two widths, `dialogWidth` in the tokens) and the
  typed-confirmation field (`promptOf`, `.dlg-confirm`) itself, in
  style.ts; the tokens test adds the primary button's ground on clay
  and rose. The walk runs the button and the typed key; the typed count
  and version have no write the web opens yet (decision 1155).
- 2026-12-31: closed. The walk sends New actor with `{}` until #359's
  argument field, which the counter's constructor refuses, so it checks
  that Shem's answer is said and the write sent once. Tiers, decisions
  1126 and 1127: the change since main touches the core (domain.ts,
  client.ts, console.ts, keys.ts, services.ts), src/web and the web
  console's fixture, so everything it reaches ran. After the merge of
  main at 985319802: `npm test`, every tier, exit 0. Its `npm run
  properties` failed at its first tier on this ticket's own property:
  `printed-command.test.ts` handed `sh -c` 12 000 commands as one
  argument (E2BIG); the script now goes on stdin. After the merge of
  main at 385c3439a, `node test/run.mjs --changed origin/main` (27
  files) chose unit (44 files), integration (30), web (20 walks), tui
  and parity, skipping acceptance: exit 0. `--properties --changed
  origin/main` chose unit (full budgets), web timing, web on Firefox
  and WebKit, tui timing, integration (full), golem actor detail and
  web on Cluster: exit 0. The website's `npm test` exit 0; markdownlint
  exit 0.
- 2026-12-31: where the dialog opens, now and later. Today only New
  actor opens it, on an empty type (`c`), which the walk covers. `c` on
  a non-empty list explains there is no method list (decision 967), and
  `H` and `x` explain that a running call must be picked first. These
  keys open it once their tickets land, per their blocked-by lists as
  filed:
  - `r`: Retry, #209 (after #245);
  - `b`: Rewind, #210;
  - `f`: Fork, #211;
  - `e`: Edit state, #212 (after #242 and #248);
  - `x`: Cancel, #216 (after #247 and #269, with a call picked in the
    Invocations tab, #206);
  - `H`: Hold, #217 (after #254 and #269).

  `c` on an existing actor opens it once Shem serves a method list.
  Unverified: which ticket serves that list.
