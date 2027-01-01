---
id: 520
title: "Console: one type the server lacks empties the whole actor list"
state: open
kind: bug
area: [console]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

The coordinator drove 207 on main ecc5ed55c with the walk's
capability stub. That connection lists the types `counter`, `cart` and
`support`, and the backing server has no `support`. The actor list
shows "0 actors" and `✗ no actor "support"`, and every sidebar count
shows "—", even though `counter` and `cart` exist and have actors
(screenshot `1280-modes.png` in the coordinator's scratchpad,
`v207-keep/`).

So one failing type fails the whole list read, not only its own part.

## Expected

The list degrades per type: it shows `counter`'s and `cart`'s actors
and counts, and names `support` as not served, with the server's words.
A type that fails never hides another type's actors.

## Done when

- Fail-first: an integration case with a connection whose types
  include one the server lacks. It fails on main, where the list is
  empty, and passes after the fix: the other types' actors and counts
  are listed, and the missing type is named as not served.
- A web walk and a TUI frame check the same case, since both draw the
  list.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`).

## Log

- 2027-01-01: filed by the console lead from the coordinator's drive
  of 207 on main ecc5ed55c.
