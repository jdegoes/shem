---
id: 517
title: "Console web: the write dialog's Reason field takes typing that is never sent"
state: closed
kind: bug
area: [console-web]
assignee: console-dialog-reason-517
created: 2027-01-01
updated: 2027-01-01
decisions: [1262]
resolution: fixed
closed_by: console-dialog-reason-517
---

## Problem

The write dialog frame (`src/web/dialog-view.ts`, lines 70 to 73 on
main 35cfed9f2) always draws a Reason input. It takes typing, and its
note says Shem records no reason for the write. So it invites input
that goes nowhere. It is also the frame's `FirstControl`, the control
that takes focus when a dialog opens, so the first key a user presses
in any write dialog lands in a field with no effect.

Ticket 458 (item 5) fixes the same field in the Invoke review frame.
Its agent found this one and left it out of 458's scope.

## Expected

- While Shem records no reasons, Reason is read-only, disabled or
  left out, as the key-hint law does for what cannot happen (decision
  1230), the same way 458 settles it for Invoke.
- Focus on open goes to the first control that does something.
- For an irreversible write (one whose dialog says it cannot be
  undone, such as 207's Interrupt), focus on open goes to Close, or to
  Reason once Reason is real, so Enter on open cannot run it. A
  reversible write, such as Invoke, may focus its action first.

## Done when

- A web walk opens each write dialog and checks:
  - Reason takes no typing, or is absent;
  - the focused control on open is one that acts;
  - in an irreversible write's dialog (207's Interrupt), the focus on
    open is not on the write's action.
- It fails first on main before the fix.
- Unit, the web tier and parity pass through the runner (decision
  1126: src/web).

## Log

- 2027-01-01: filed by the console lead from ticket 458's agent's
  report, on main 35cfed9f2.
- 2027-01-01: the irreversible-write focus rule added by the console
  lead from the coordinator's drive of 207 on main ecc5ed55c, where
  the Interrupt dialog opened with focus on Call.
- 2027-01-01: the walk, `test/system/web/dialog-reason.walk.ts`. It
  opens each write dialog the web opens: New actor on a local
  connection, on production, and behind the capability stub once the
  create answered 501, plus 207's named Interrupt on a stub harness's
  Agent tab. In each it checks that the focus on open acts and that
  Reason takes no typing. On Interrupt it also checks that the focus
  on open is not on Run.
- 2027-01-01: fail-first, through the runner (`--changed origin/main`,
  exit 1), on main 845389838's code with the walk alone:
  - `local: Reason takes typing ("x")`, and the same on production,
    on the 501 and on Interrupt;
  - `a 501: the focus on open is outside the dialog (body …;
    autofocus: button "Close")`. Run held the focus at open, and the
    frame removed it once it heard the 501;
  - `Interrupt: an irreversible write opens with the focus on its
    Run, so Enter runs it`.

  An earlier run, on main 26a56c4e4 before 207, failed on the first
  two. `evidence/ticket-517/fail-first*.log.gz`.
- 2027-01-01: the fix (decision 1262).
  - In `src/web/dialog-view.ts`, Reason is disabled where Shem records
    no reason. The focus trap's first end is Reason where it takes
    one, else the confirm field, else Copy.
  - Close, keyed anew when it becomes the first focus, focuses itself
    as it mounts.
  - Reversibility is the dialog's own field, `Dialog.undoable`, which
    `Dialog.names` carries too. It is false for Cancel and CancelTimer
    (`dialogFor`) and for Interrupt (`interruptDialogFor`). Where it is
    false, the notes say `copy.dialogs.notes.cannotUndo`, and the first
    focus is Reason where Reason is real, else Close.
  - A unit case in `test/unit/dialogs.test.ts` holds that a dialog says
    it cannot be undone exactly where the field is false, the frame's
    named Interrupt included.
- 2027-01-01: tiers before the rebase onto 207, on main 26a56c4e4 with
  the Reason and focus fix only: `--changed origin/main` passed (exit
  0). Unit took 3 s, integration 30 s, web 180 s and parity 57 s.
  `evidence/ticket-517/changed-pre-207.runner.txt`.
- 2027-01-01: tiers on main 845389838, under decision 1126 (src/core,
  src/web), each its own step on the machine's lock.
  - `--changed origin/main` passed (exit 0). Unit took 8 s,
    integration 54 s, web 179 s, tui 151 s and parity 41 s.
  - `--properties --changed origin/main` exited 1. Unit full, web
    timing, tui timing, web on Firefox (313 s) and web on WebKit
    (244 s), both with the new walk, passed. Integration (full) failed
    in 3 suites of `capabilities-providers.test.ts`, whose provider
    reinstall met another file's install of the same provider on its
    lock. That race was already on main, and 517 does not reach it:
    it is ticket 525.

  `evidence/ticket-517/changed.runner.txt` and
  `properties.log.gz`.
- 2027-01-01: at the lead's ruling, 517 lands after 525's fix. It is
  rebased onto 525 (6c746d6ad) on main a11254164, which includes
  ticket 347. 525's `vitest.config.ts` reaches every test, and 347
  changed core `copy.ts` and `keys.ts`, which the dialog reaches. So
  both tier runs are repeated, each its own step, against
  origin/main.
  - `--changed origin/main` passed (pid 60104, exit 0; merge base
    a11254164). Every tier ran: unit 9 s, integration 60 s, web
    159 s, tui 106 s, parity 36 s, acceptance 0 s.
  - `--properties --changed a11254164` passed (pid 43563, exit 0).
    Web on Firefox took 337 s and web on WebKit 219 s, both with the
    new walk. Integration (full) took 65 s, golem actor detail 75 s
    and web on Cluster 35 s.

  `evidence/ticket-517/changed-525.log.gz` and
  `properties-525.log.gz`.
- 2027-01-01: by then main was at c4a0a0436. It had 525 (462c7f3bb)
  and, after it, ticket 515 (Shem's and Cluster's test runners) and
  tickets 512 and 513, which change core Shem's
  inspection (`Http.ts`, `internal/inspect.ts`, `inspection.ts`,
  `statics.ts`, `Harness.ts`). The console runs on that code, and
  517's Interrupt walk reads an inspect route. So under decision 1203
  both tier runs are repeated on the rebased commit.
  - `--changed c4a0a0436` passed (pid 14382, exit 0). Unit took 8 s,
    integration 43 s, web 150 s, tui 101 s and parity 34 s.
    Acceptance was skipped, since no acceptance test reaches the
    change.
  - `--properties --changed c4a0a0436` passed (pid 24400, exit 0).
    Web on Firefox took 242 s and web on WebKit 218 s. Integration
    (full) took 60 s, golem actor detail 73 s and web on Cluster
    38 s.

  `evidence/ticket-517/changed-final.log.gz` and
  `properties-final.log.gz`.
- 2027-01-01: rebased onto main b4daa3454 with nothing rerun. Since
  c4a0a0436, main adds tickets 540, 541, 542 and 552. Their code
  changes are Shem's, Cluster's and Cloudflare's own test files
  (`adversarial121`, `stream-bounds`, `torn-stop`), which no console
  test or fixture loads.
- 2027-01-01: CI, added by the console lead (decision 1203): the first green
  console run after this landing is run 53197505276 on Shem 7d2fce6 (main
  6579114), with all 16 jobs green.
