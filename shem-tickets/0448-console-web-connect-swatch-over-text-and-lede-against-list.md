---
id: 448
title: "Console web: Connect's colour swatch covers the card's text, and its lede contradicts the list"
state: closed
kind: bug
area: [console-web, console]
assignee: agent (branch console-connect-fixes)
created: 2026-12-31
updated: 2027-01-01
decisions: [988]
resolution: fixed
closed_by: agent
---

## Problem

The coordinator drove Connect on main 985319802, opened by `:connect`
over the shop seed, at 1440px and at 760px. The found card, the form
and `n` all work. Three defects showed at both widths:

1. **The swatch covers the text.** On the "local" saved card, the clay
   colour bar (about 26×56 px, at the card's left) is drawn on top of
   "local" and `http://127.0.0.1:…`. It hides the name's first letter
   and the URL's first characters.
2. **The lede contradicts the list.** The lede says "No connection is
   saved yet. Connect to the one found, or add one below.", while SAVED
   CONNECTIONS lists "local", "not used yet". Either the found
   connection is not saved, and so does not belong under Saved, or it
   is saved, and the first-run lede is wrong.
3. **Minor: the tags.** "local" and "this tab" are two separate pills
   with uneven padding, unlike the chips elsewhere.

The walk of #197 checks that cards keep off the pane and that nothing runs
past its card. It never checks the swatch against the card's own text,
nor the lede against the list.

## Expected

- The swatch has its own column; the card's text starts past it, and
  no text box meets the swatch's box.
- The lede and the list say the same thing. Which one is right follows
  from the project file. If the found connection is not in it, it is
  drawn under its own heading (found, not saved), and the first-run
  lede stands. If it is in the file, the lede is the one for saved
  connections. The choice is logged as a decision (block 980, #197's).
- The tags are drawn with the chip style the rest of the console uses,
  at equal padding.

## Plan

- Read the Connect view and the project file's model; pick the rule
  in item 2 by what the file holds, and log it.
- Lay the swatch out in its own grid column.
- After #197's agent's ticket 436, or before it if that one waits on a
  run.

## Done when

- **System** (`connect.walk.ts`), at every width the layout walk takes:
  - every text box of each saved and found card keeps off its swatch's
    box. This fails first on main 985319802 and its failure goes in the
    Log;
  - the lede matches the list: the first-run lede only when the saved
    list is empty, and the saved list's count agrees with the project
    file. This fails first on main 985319802;
  - the tags' computed padding equals the chip style's.
- **Unit**: the core's Connect screen gives the lede from the same
  count the list is drawn from, with a planted twin that reads another
  count and fails.
- Under decision 1126: unit, web and parity, plus the integration
  files that import the Connect screen.

## Log

- 2026-12-31: filed by the console's lead from the coordinator's drive
  of main 985319802 at 1440px and 760px. Assigned to #197's agent.
- 2026-12-31: taken on branch console-connect-fixes, from main
  20fc58623, which holds 985319802's Connect unchanged.
  - **Fail first.** The walk's new checks ran on main's code
    (671f11a2c, `npx vitest run --project web connect.walk` under the
    package lock, exit 1, 9 of 9 failed):
    - first run: "the saved list's count is the files': expected 1 to
      equal +0". The saved list held "local", which no file holds;
    - at every layout width, the swatch. "local" at
      `[265,179,364,18]` met the swatch at `[251,179,26,56]`. The
      card's `.band` took the page's trouble band's padding, so it was
      drawn 26 px wide over a 4 px column;
    - at 1440 px, the three said together: the lede ("the saved list
      holds 2, the files 1") and the tags ("a tag's padding 0px 8px,
      the chip's 4px 8px").
  - **The rule** (decision 988): saved is what a file holds. The
    listing carries the files' names (`Listing.saved`). Every other
    connection goes under "Found, not saved". The lede comes from the
    saved rows' count (`ledeOf`), and the keys move in drawing order.
  - **The fix.** The swatch is `.swatch`, in grid column 1, and every
    cell is placed. The tags are in one `.tags` group with the chip's
    padding.
  - **Unit.** `test/unit/connect.test.ts`: four listings (found only,
    saved only, both, a given one saved by name), each with the lede
    for the saved list it draws. Its planted twin, a lede from all the
    listing's connections, is caught on "found only". The files' law
    now checks `Listing.saved`. 15 of 15 pass, and tsc is clean.
- 2026-12-31: main at 3a9d60a6f merged (one conflict, DECISIONS.md,
  both kept). `node test/run.mjs --changed 3a9d60a6f` selected 16
  files: unit (48 files), integration (31), web (20), tui and parity.
  It stopped at unit, failing 1 of 500. `tokens.test.ts` requires
  that every class the web views add is one the stylesheet styles.
  The card's rewrite had dropped `.conn-card .badge.current`, whose
  only rule had been its grid column. The `.tags` row places it now,
  so the rule marks the connection in use: the text colour, edged in
  clay. `tokens.test.ts` passes 8 of 8, and the run starts again.
- 2026-12-31: the second run, at 3b1cb9863, passed unit (500 of 500)
  and integration (148 passed, 7 skipped, 19 todo). It stopped at
  web, 1 failed of 90: `connect.walk.ts`'s keyboard walk focused
  `.conns`, which now names two lists, found and saved (a strict-mode
  violation). The walk focuses the saved list by its label. `k` moves
  from "second" up to "local" in the found list, and `j` moves back.
  The walk passes 9 of 9 alone, tsc is clean, and the selection
  starts again.
- 2026-12-31: main at d95072fdd merged (DECISIONS.md conflicted, both
  kept; `copy.ts` merged clean). At 22e44a249,
  `node test/run.mjs --changed d95072fdd` selected 16 files and passed
  every tier chosen, exit 0:
  - unit: 501 of 501;
  - integration: 148 passed, 7 skipped and 19 todo;
  - web: 95 passed, 1 skipped and 1 todo (`connect.walk.ts` 9 of 9);
  - tui;
  - parity: 28 passed, 1 skipped.

  Acceptance was skipped, since no acceptance test reaches the change.
- 2026-12-31: main at 97a2dc61d merged (DECISIONS.md conflicted, both
  kept; main's `copy.ts` adds ticket 225's Deploys screen). Under
  decision 1126 the change reaches `src/web`, so properties ran: at
  2346ebfc5, `node test/run.mjs --properties --changed origin/main`
  passed every tier chosen, exit 0:
  - unit (full budgets): 527 of 527;
  - web timing and tui timing;
  - web on Firefox and on WebKit: each 97 passed, 1 skipped, 2 todo;
  - integration (full): 155 passed, 1 skipped and 19 todo;
  - golem actor detail, on a throwaway server whose log the harness
    kept;
  - web on Cluster: 3 of 3.

  Every Done-when item has run, so the ticket is closed.
- 2027-01-01: main at 243b225a3 merged (DECISIONS.md conflicted, both
  kept). The only shared file was `copy.ts`, where ticket 475 (decision
  1230) added a key table and key names. Its logic elsewhere
  (`hints.ts` and the two hosts' views) does not read Connect's rows,
  which are what this ticket changed. The web's Connect always offers
  `copy.keys.connect` ("Connect always lists the New connection row",
  `src/web/views.ts`), and the terminal's offers back only. Unit passed
  740 (1 skipped), and tsc was clean.
  - **The run.** At 395619eb1, `node test/run.mjs --changed
    origin/main` selected 16 files. It passed unit (551 of 551),
    integration (149 passed, 7 skipped and 19 todo), web (105 passed, 1
    skipped and 3 todo), tui and parity (28 passed, 1 skipped), and
    skipped acceptance. Its log ends with `[run] every tier chosen
    passed: unit, integration, web, tui, parity`, and it holds no
    `stopping` and no `[run] stopped` line.
  - **Its exit code was not captured.** The run was the first step of
    one shell running `a && b`, whose second step was
    `--properties --changed origin/main`. The coordinator then asked
    for that second step to be dropped. Under decision 1051, one
    rerun of the affected tiers covers a shared source file, and the
    properties run at 2346ebfc5 stays the evidence for Firefox, WebKit
    and Cluster. The second step had not started, and the only way to
    drop it was to stop the shell (PID 34565), which was the agent's
    own. The first step then ran on, reparented, with no shell left to
    write its exit code.
  - **Why the summary line means exit 0.** In `test/run.mjs`, a failed
    tier says `[run] stopped at …` and calls `process.exit(1)`
    (lines 143 to 146). A signal says `SIGINT` or `SIGTERM: stopping`
    and exits 130 or 143 (lines 83 to 92). Line 150 prints `every tier
    chosen passed` only after every tier has passed, and line 151,
    `release()`, is the last statement, after which Node exits 0.
  - **From now on**, each run step is launched as its own command, and
    each writes its exit code to a file
    (`…; echo $? > <absolute path>/<step>.exit`). A step dropped later
    is then never launched, and every exit code survives whatever
    happens to a parent.
  - The properties step was never launched, so it queued nothing on
    the lock: no entry in `~/.tmp/shem-console-test-lock/queue` names
    the agent's PIDs.
- 2027-01-01: main at d4d13dbd1 merged (DECISIONS.md conflicted, both
  kept). The files both sides changed are docs only: README.md,
  Shem's guide and DECISIONS.md. Nothing reruns (decision 1051).
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53102227050 on jdegoes/shem d37b764, the first green
  run at or after this ticket's sync 390e30b, all 8 jobs green.
