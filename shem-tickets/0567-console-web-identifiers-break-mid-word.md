---
id: 567
title: "Console web: a long identifier wraps mid-word, not between its words"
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

The coordinator's browser check of ticket 550 (main 6b920a99e) found
a long function name in cart's static graph broken mid-word. It read
"…CarrierI / nTheRegion" at 1280 and "…CarrierInThe / Region" at 760.
The console wraps identifiers with `overflow-wrap: anywhere`
(`src/web/style.ts`, in several places), which breaks at any letter.

## Expected

An identifier that has to wrap breaks between its words: at a camelCase
boundary, and after `/`, `.`, `:` and `-`. It breaks anywhere only
when a single word is wider than its box. This holds in the static
graph and everywhere else the console wraps an identifier: actor
types, keys, methods, function names, and paths.

A `<wbr>` at each boundary, made by one shared helper over the
identifier's text, is the candidate. The text copied and the
accessible name stay the identifier itself.

## Done when

- Fail-first, on main: a unit case over the helper's boundaries
  (`placeOrderWithCarrierInTheRegion`, `a.b/c`, a single long word), and
  a web walk at 1280 and 760 whose stub gives the static graph a long
  camelCase name. The walk asserts that every line break in it falls
  at a boundary, and fails on main.
- The helper is used wherever the console wraps an identifier. Each
  such place is named in the Log.
- Copying an identifier gives it without break characters (a case).
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-01: filed by the console lead from the coordinator's check of
  ticket 550. It is low priority. Ticket 528 is the terminal's tab
  strip, a designed short form, so it isn't folded in here.
