---
id: 347
title: "Console TUI: actor detail, its header, its trouble and its tabs (C12)"
state: closed
kind: feature
area: [console-tui]
assignee: agent (branch console-tui-detail-347)
created: 2026-12-30
updated: 2027-01-01
decisions: [514, 784, 915, 916, 1274, 1275, 1276, 1277]
resolution: fixed
closed_by: null
---

## Problem

Actor detail (`research/console-interaction-guide.md`, "4 Actor detail (C12)"):
the header (status, id, turn, mode, version, the attempt band and the trouble
line), tabs 1 to 8, the write keys on every tab, the Golem warning before an
inspect that would update. Below 120 columns the terminal's header keeps turn,
mode and version and folds the rest behind `⋯`, and the action keys fold into
More. The web builds it in #202, with the trouble table in core "so the TUI
opens actors the same way".

## Expected

- The detail over #202's Logic: the header, the band, the trouble line, the
  tab strip (`1` to `8`), the write keys shown in the header row.
- The narrow rule at 120 columns, the minimum at 80×24.
- Opened from every link the same way (#336's deep links, a list's `Enter`, a
  check's actor).

## Plan

- After #339, #340 and #189 (whose first slice drew the header and State); needs
  #202 (the detail's Logic). On Golem the revision comes from an inspect until
  #261 (Golem's revision read without an inspect) lands, a gain.
- Step 2 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #202; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #258 (serve each actor's code
  revision). Until then: the header shows the version from today's `inspect` and
  marks the revision as unknown.
- Map items: C12 (`research/console-functionality.md`).
- Guide sections: "Actor detail (§4)"; "4 Actor detail (C12)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  1, 50, 68.
- TUI mock frames (`console/mocks/tui/frames/`): `42-state-tree.txt`,
  `57-outbox.txt`, `114-narrow-detail.txt`, `115-minimum.txt`,
  `165-canary-detail.txt`, and the rest of the map's trace for C12.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/detail.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `1` to `8` switch tabs, the write keys open their dialogs from every tab (or
  show disabled with the reason the capability map gives), More on the folded
  header; the fold at 120 columns is tested on `src/tui/layout.ts` in
  `test/unit/tui/detail-layout.test.ts` (pure).
- **Integration:** `test/integration/tui/detail.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - a seeded order opens with its header (status, turn, mode, version from
    today's `inspect`, the revision marked unknown until #258) from a list's
    `Enter`, a deep link and a check's actor alike;
  - on a Golem connection played by #331's capability stub, the warning shows
    before an inspect (the gain of #261 lands as `describe("golem revision")`);
  - o-48213 at turn 41 with attempt 42✘ and its trouble line lands with #240 and
    #258 as `describe("incident")`.
- **System:** `test/system/tui/detail.frames.ts` (the real TUI on Bun under a
  pty, per #333): the detail at 80×24, 120 (folded) and 140 columns. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's actor detail, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2027-01-01: taken on branch `console-tui-detail-347`, before 350, on
  the lead's word: 348 to 351 all stand on 347, and a partial strip
  would break the key-hint law (decision 1230). The terminal draws the
  core's `actorScreenOf`. The tabs it does not draw yet say which
  ticket brings each (350, 351) and own no key until then (decision
  1274). The Golem ask needs nothing Shem does not serve: the core's
  gate asks before the first inspect, and reading the revision without
  one is ticket 261's gain. So no route ticket is filed (decision 1277).
- 2027-01-01: "opened from a check's actor" waits on checks being
  served (ticket 277). The integration test keeps it as a todo beside
  `describe("golem revision")` (ticket 261) and `describe("incident")`
  (tickets 240 and 258).
- 2027-01-01: fail-first on main 234a129d9 with only the five test
  files: `node test/run.mjs --changed origin/main` exit 1, "stopped at
  the build tier: it failed (2)". The type check names what the tests
  need: `actor-screen.ts` has no exported member `TERMINAL_LATER`,
  `FOLD_COLUMNS` or `TERMINAL_TABS`; `layout.ts` has no exported member
  `detailHeader` or `tabStrip`; `'columns' does not exist` on the
  screen's props; and `Property 'terminalLater' does not exist` on
  `copy.actor.body`.
- 2027-01-01: `--changed origin/main` on de36520c4 (pid 62997) exit 1
  at the tui tier; fixed in 64b12795a. `first-slice.frames.ts` still
  looked for `1 State`, which the strip cuts at 80 columns, so it now
  looks for `[1 Sta` (the cut itself is ticket 528). In
  `key-hints.frames.ts`, "Actor: the key line lacks "esc"": the row
  drops keys from the last, and `y copy command` pushed back off at 80,
  so the terminal names `y` last. The parity scenario compared the
  connection's "connected" with the actor's status words and now
  leaves it out. The two files rerun exit 0 each.
- 2027-01-01: breakages planted one at a time in a scratch worktree at
  64b12795a's tests, each run directly (the detail unit files,
  `detail.frames.ts`, and parity's #347 scenario), restored after each.
  Base: all three exit 0. Every breakage is caught, so no assertion is
  added:

  | Breakage | Caught by | Failure line |
  | --- | --- | --- |
  | fold at 140 | layout: fold | `expected 140 to equal 120` |
  | fold at 140 | play: fold | `… to include 'not given'` |
  | fold at 140 | play: write keys | `… to match /c invoke .* x cancel/` |
  | no tab 4 | layout: strip fits | `30: digit 4: … to include '4'` |
  | no tab 4 | play: tabs | `expect(text /\[4 Invoc/).toExist()` |
  | no tab 4 | frames: 80, 120, 140 | `never invocations selected` |
  | no tab 4 | parity: #347 | strip: `- "4 Invocations"` |
  | Events on 2 | play: tabs | `expect(text /\[2 Histo/).toExist()` |
  | Events on 2 | frames: 80, 120, 140 | `never history selected` |

  Layout is `detail-layout.test.ts`, play `detail.play.ts`, frames
  `detail.frames.ts`; each play line ends "nothing matches". "Fold at
  140" is `FOLD_COLUMNS` 140; "no tab 4" is the strip dropping its
  fourth tab; "Events on 2" swaps the terminal's `2` and `9`.
  The frames test and parity do not catch the fold threshold (their
  sizes fold either way), and parity presses no key.
- 2027-01-01: `--changed origin/main` again on 64b12795a's fixes (pid
  14619) exit 0: unit, integration, web, tui and parity passed.
  `--properties --changed origin/main` (pid 62887) exit 0: unit (full
  budgets), web timing, web on Firefox and WebKit, tui timing,
  integration (full), golem actor detail and web on Cluster passed.
- 2027-01-01: CI, added by the console lead (decision 1203): the first
  green console run after this landing is run 53188815595 on Shem
  84fd0a3 (main c4a0a0436, which has this landing), with all 8 jobs
  green, Intel properties included. It was held while the two red Intel
  Firefox runs (7c2c76a, 938d2ec) were looked into. Those reds came on
  code that this run later passed, so they are intermittent and tracked
  in ticket 549, not caused by this landing.
