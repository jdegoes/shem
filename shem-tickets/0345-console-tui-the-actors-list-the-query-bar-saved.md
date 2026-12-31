---
id: 345
title: "Console TUI: the Actors list, the query bar, saved views and the cost notice (C5, C6, C7, C11)"
state: closed
kind: feature
area: [console-tui]
assignee: console-tui-list
created: 2026-12-30
updated: 2026-12-31
decisions: [502, 514, 757, 784, 915, 916, 974, 975, 976, 977, 978]
resolution: fixed
closed_by: null
---

## Problem

The Actors list (`research/console-interaction-guide.md`, "3 Actors (C5, C6, C7,
C11, C45, C46)") is paged and sorted by last activity, with its query bar (`/`),
completion and errors that point at the token (#199), saved views (C7), marks
(`Space`), the "12 new · show" hold (decision 757), and the cost notice before
a scan that wakes many actors (C11). The web builds it in #200; the terminal
draws it as a table with a cursor, the detail beside it at 140 columns, and the
query bar at the top of the list.

## Expected

- The list, query bar, completion and errors, marks, `d` to compare two marked
  rows, `*` for all matching, the write keys on the focused or marked rows, `c`
  with no row for New actor, over #200's and #199's Logic.
- Saved views from `:` and the palette, opened as links (`shem console
  /actors?q=...`, C7).
- The cost notice and the Golem cap (C11) before a scan, with the count of
  requests.
- Narrow widths: columns drop in the design's order, never the status.
- Compare two actors (use case 45): `Space` on two rows of one type, then `d`,
  opens both states side by side in State (#348) with the differing paths
  marked; "add as column" there adds the differing path to this list.

## Plan

- After #339, #340 and #189 (whose first slice drew this list); needs #200 (the
  list's Logic), #199 (the query language) and #275 (live data).
- Step 2 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #200 (and #199 for the query bar); it owns the Logic, and
  this ticket is its terminal view.
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #251 (server-side queries over actors
  and calls). Until then: the query runs over one loaded page and the footer
  says so; "All N matching" is "load all to act".
- Map items: C5, C6, C7, C11 (`research/console-functionality.md`).
- Guide sections: "Actors (§3)"; "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  5, 45, 51, 65, 68.
- TUI mock frames (`console/mocks/tui/frames/`):
  `01-actors-no-phantom-attempt.txt`, `38-actors.txt`,
  `39-actors-completion.txt`, `40-actors-error.txt`, `41-actors-marked.txt`,
  `109-staging-cost.txt`, `113-narrow-actors.txt`,
  `273-actors-golem-capped.txt`, and the rest of the map's trace for C5, C6, C7
  and C11.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/actors.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `/` and completion, an error pointing at its token, `Space` marks, `*`, `d` on
  two marks of one type (and its refusal on two types), the hold behind "N new ·
  show" while the cursor has moved; the column-drop order is tested on
  `src/tui/layout.ts` in `test/unit/tui/actors-layout.test.ts` (pure).
- **Integration:** `test/integration/tui/actors.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - `type:order` returns the seed's orders and says where it ran (over one
    loaded page, the footer says so, until #251);
  - a saved view reopens from its link (`shem console /actors?q=...`);
  - the cost notice counts the requests a scan would make; the Golem cap through
    #331's capability stub;
  - `d` on two seeded orders opens the comparison with the paths that differ;
  - `status:defect attempt.version:v14` returning the incident's 23 lands with
    #240 and #258 as `describe("incident")`; until then those terms answer "not
    available on this connection".
- **System:** `test/system/tui/actors.frames.ts` (owned here; the real TUI on
  Bun under a pty, per #333): the list at 80×24, 120 and 140 columns (split),
  the query error, the cost notice, marked rows, and use case 45's steps 1 to 3
  and 5 (query, mark, `d`, add as column). Its scenarios join #334's parity
  check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Actors list, query bar, compare and saved views, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: assigned to the console-tui-list branch, ticket 426's
  agent (the terminal host's), which numbers its decisions 974 to 979,
  each citing 345 (decision 974).
- 2026-12-31: built. `src/tui/actors.ts` draws core's `actorsScreen`
  over `ActorListLogic`, and `src/tui/compare.ts` draws core's
  `CompareLogic` (decisions 975 and 976). Core gains only
  `CompareEvents.AddedColumn`, an optional `width` prop on
  `CompareLogic`, and the copy blocks `tui.actors`, `tui.views` and
  `tui.compare`. The columns are ticket 422's `fitHeads` and
  `hiddenNote` through `fitColumns` in `src/tui/layout.ts`, with no
  second copy. The palette saves and opens views in the web's
  `console-views.json` (decision 977). The TUI client now forwards the
  provider (decision 978). The integration test found that without it a
  Cloudflare connection read its counts before the cost notice asked.
  The notice and the cap come from core's cost table; no host code
  names a provider.
- 2026-12-31: **Not yet run:** `describe("incident")`, which waits on
  #240 and #258. It is one `it.todo` in
  `test/integration/tui/actors.test.ts`. Until those land, its terms
  answer "not available on this connection", and that is tested.
- 2026-12-31: **Failures before the fixes.** Each new frame check was
  run on the base, 563555f57, with `actors.frames.ts` copied in, and
  all 8 failed:
  - "AssertionError: the heads:" at 80×24, 120×30 and 140×40;
  - "the list on the left, its heads kept";
  - "never the caret", "never the cost notice", "never the bulk bar"
    and "never the orders matched".

  The new parity block failed on the base too, 2 of 2: "the terminal
  side failed (1): ... never the frame for
  /?q=type%3Aorder&connection=local".

  On the branch, the first full TUI tier (PID 2969) exited 1:
  - "a word cut at the edge: argest first│", because a list line filled
    the panel's last column. Fixed: the list stops one column short of
    the edge, and so does the comparison ("paths differ│", found by
    `actors.frames.ts`).
  - `first-slice.frames.ts` looked for "g G" in the key bar. That bar
    is now the list's own `copy.tui.actors.keys`, and the test reads
    that.
- 2026-12-31: **Snapshots.** `fit.frames.ts.snap` changed for Actors and
  ActorsOfType at 80×24 and 140×40, and for Actor at 140×40, in 256
  colours. The list now draws `actorsScreen`: a query bar, a status
  line with the sort, a STATUS column, `fitHeads`' drop order and its
  hidden note. Main's ticket 424 sets the type column's width by its
  longest value. Rows, before → after:
  - Key bar, 80: `j k move   enter open   g G first, last   : view` →
    `j k move   enter open   / query   space mark   : view`. These are
    the list's own keys; `d compare` drops at 80.
  - First line: `5 actors` → `/` (the query bar), then
    `5 actors   sorted by last activity, newest or largest first`.
  - Heads, 80: `TYPE  KEY  TURN  LAST ACTIVITY` → `STATUS  TYPE  KEY
    TURN  LAST ACTIVITY ↓`. Status always stays, and the sort is marked.
  - Rows, 80: `▸ cart  ####(40)  2` → `▸—  cart  ####(32)  2`.
    That is the status `—`, the type at its longest value, and a key 32
    wide, so it fits.
  - Foot, 80: a blank row →
    `3 columns hidden at this width: mode, version, open · status, …`.
    The note names what dropped, cut with `…` at the panel.
  - Heads, 140: `TYPE  KEY  TURN  LAST ACTIVITY` → `STATUS  TYPE  KEY
    MODE  TURN  VERSION  LAST ACTIVITY ↓  OPEN`, every column. The foot
    is `status, version and open receipts: not served by this
    connection yet`.
  - Actor at 140, the list beside it: `TYPE  KEY  TURN  LAST…` and rows
    ending `just…` → `STATUS  TYPE  KEY  LAST ACTIVITY ↓`, with the
    rows' `~~~~` whole and the note `4 columns hidden at this width:
    mode, turn, version, open · stat…`. The old list cut LAST ACTIVITY
    mid-word. The new one drops whole columns instead.
- 2026-12-31: **Tiers** (decision 1126). `git diff --name-only
  563555f57 HEAD` names `src/core/compare.ts` and `src/core/copy.ts`,
  so this change runs everything. Main was merged at 4e5eab506 (after
  a8ab3cf0e: tickets 426, 432, 433 and 431). Its `src/core/actor-list.ts`,
  `screens.ts` and `cost.ts` are imported by the list (decision 1127),
  so after the merge the build, tsc, unit and every failing TUI file
  were rerun. The full run was then made on the final code, below.
- 2026-12-31: the first final `npm test` passed build, unit,
  integration, web and tui, then failed at parity, 4 of 29. The failing
  tests were the first slice's "the actor list: the same facts on both
  hosts", its two planted mismatches, and "two keys sharing their first
  20 characters". Each failed with `terminal [{"turn":null,...}]`
  against the web's `[{"turn":4,...}]`. The terminal's facts reader
  (`test/system/tui/facts.ts`) cut cells at the four
  `copy.list.columns`, so on the new list the TURN cell ran into
  VERSION (`2      —`). It now reads a header by core's heads that it
  draws, needing TYPE and KEY, so a cell ends where the next drawn
  column starts. After the fix, `frame-facts.test.ts` passed (12) and
  `parity.test.ts` passed (28 of 28). The tui and parity tiers were
  then run again.
- 2026-12-31: the first final `npm run properties` passed build, unit
  (full budgets) and web timing. "web on Firefox" then failed 1 of 79:
  `frame.walk.ts` "at 1121px", `page.goto: Timeout 30000ms exceeded`.
  This branch changes no `src/web` file. The run overlapped other
  worktrees' runs, which were not yet under the machine lock, and it
  was not retried. Main was then merged again at 3ce08c61e (it includes
  985319802: tickets 197, 441 and 444). Its core changes (copy, keys,
  cost, actor-list, frame, and `src/tui/store.ts` moved to
  `src/shared/store.ts`) overlap this list, so the merge reran
  everything. The conflicts were resolved by hand:
  - `src/tui/main.ts` now imports `viewStoreOf` from the shared store;
  - `src/tui/views.ts` keeps both main's `Connect` screen and this
    list's props;
  - `DECISIONS.md` keeps both sets of entries.

  After the merge, tsc was clean and unit passed (642). The final runs
  are under `SHEM_CONSOLE_LOCK_DIR`.
- 2026-12-31: `npm test` on ff28c2cb8 passed build, unit, integration
  and web, then failed at tui on two fit snapshots: Connect at 80×24
  and at 140×40. Ticket 197's Connect screen had shown the list's old
  keys (`j k move   enter open   g G first, last`). This branch's key
  bar for lists (`/ query   space mark`) reached Connect too. Fixed:
  Connect keeps its keys from ticket 197, so its snapshots are
  unchanged, and `fit.frames.ts` passed 55 of 55. Since that change is
  `src/tui` only, the run went on with the tui, parity and acceptance
  tiers, then `npm run properties`.
- 2026-12-31: **Runs that close it.**
  - `npm run properties` on ff28c2cb8 (PID 39505) exited 0, and every
    tier passed: build 9 s, unit (full budgets) 5 s, web timing 25 s,
    web on Firefox 963 s (the `frame.walk.ts` timeout did not recur
    under the lock), web on WebKit 824 s, tui timing 23 s, integration
    (full) 474 s, golem actor detail 117 s and web on Cluster 38 s.
  - Main was merged at 385c3439a (it brings ticket 446's machine-wide
    lock; `grep -q shem-console-test-lock test/lock-dir.mjs` exits 0).
    `node test/run.mjs --changed 5d8e59ea9` named 68 files, and main's
    `code/shem-cloudflare/src` changes select every tier. That run
    (PID 95454, `SHEM_CONSOLE_LOCK_DIR` unset) exited 0: build 28 s,
    unit 5 s, integration 282 s, web 608 s, tui 130 s, parity 32 s and
    acceptance 0 s.
  - Earlier, on ff28c2cb8, the same tiers before tui passed: build
    125 s, unit 6 s, integration 342 s and web 579 s.
  - `npm test` in `code/shem-website` (build and links) exited 0, with
    42 pages and 0 broken links. `markdownlint .` exited 0.
- 2026-12-31: closed. The checks are listed in the landing report:
  `npm test` and `npm run properties` in `code/shem-console`,
  `npm test` in `code/shem-website`, and `markdownlint .`.
