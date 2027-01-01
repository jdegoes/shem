---
id: 517
title: "Console web: the write dialog's Reason field takes typing that is never sent"
state: open
kind: bug
area: [console-web]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
