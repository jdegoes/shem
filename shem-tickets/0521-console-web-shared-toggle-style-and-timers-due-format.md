---
id: 521
title: "Console web: the shared toggle style reads selected as disabled, and Timers shows DUE as raw ISO"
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

The coordinator found these driving 207 on main ecc5ed55c, at
1280×800 and 760×900:

1. On Modes, the selected "Chart" toggle has pale text inside an
   orange ring. It reads as disabled beside "Path as list". This is
   ticket 458 item 7 again: 458 fixed the Sequence toggle locally, not
   the shared toggle style.
2. Timers shows DUE as raw ISO, "2099-01-01T00:00:00.000Z", while every
   other time in the detail is formatted (a time such as 16:29:56.957,
   or a date).
3. The second timer row's "no Cancel" reads oddly.

## Expected

1. Every selected toggle reads as selected (filled, or dark text),
   from the shared style, not per toggle.
2. DUE uses the detail's time formatter, with the full timestamp in
   its title.
3. The cell reads "can't cancel", with the reason in its title.

## Done when

- `layout-checks.ts` checks the selected-toggle contrast on every
  toggle a walk finds, not only Sequence's. It fails first on Modes on
  main.
- A walk checks that no cell in Timers shows a raw ISO timestamp, and
  that the Sleep row reads "can't cancel". Both fail first on main.
- The web tier, unit and parity pass through the runner, plus Firefox
  and WebKit for the changed walks.

## Log

- 2027-01-01: filed by the console lead from the coordinator's drive
  of 207 on main ecc5ed55c. Item 4 of that drive (the Interrupt
  dialog's focus) went to ticket 517.
