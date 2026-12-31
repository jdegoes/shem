---
id: 461
title: "Console: Invoke on an existing actor from Shem's served method list, on the web and in the terminal"
state: open
kind: feature
area: [console-core, console-web, console-tui]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [967, 1151, 1200, 1064, 1065]
resolution: null
closed_by: null
---

## Problem

Ticket 459 landed on main at 784b53567 (decisions 1064 and 1065,
provisional). Shem now serves `GET /<actor>?methods` behind the
inspection gate, waking no actor, plus `shem methods <actor> [--json]`
and a read-only MCP tool `methods`. Each method carries its args,
result, emits, receives and error schemas. Golem's live check is still
pending, and handles are left to ticket 248.

The console does not use it. `c` on an existing actor still says Shem
serves no list of its methods (decision 967, `copy.writes.noMethods`).

This is the first slice of Invoke. Tickets 215 (web) and 359 (terminal)
own the whole dialog: trigger, submit, schedule, streamed answers,
held actors, What-if (#214). Here, a call to a method of an existing
actor, sent from a form drawn from the served schemas.

## Expected

- **Probe:** the capability map probes `GET /<actor>?methods`, a GET,
  so it is allowed on read-only connections (decision 985).
- **The dialog:** `c` on an existing actor (a list's focused or marked
  row of one type, or the detail) opens Invoke in ticket 208's dialog
  frame. It picks the method, then shows a form generated from the
  method's args schema, validated against that schema before send.
- **Guard:** decision 1151's text is kept: the call runs even if the
  actor changed since the view, with the view's age.
- **Answer:** the result is shown against the method's result schema,
  and an error against its error schema.
- **Without the route:** on a provider or a Shem version that does not
  serve it, decision 967's note stays. That is decided by the probe's
  answer, never by the provider's name.
- **Copy as command:** the dialog prints the equivalent `shem call`, as
  208's frame does.

## Plan

- Core (`src/core/`): the probe, a `Methods` query and its Schema, and
  schema-to-form: one form model per JSON Schema kind, shared by both
  hosts.
- Web (`src/web/`) and terminal (`src/tui/`): each draws the form in
  its own dialog frame.
- Decision 1200 said `c` opens Invoke once the route is served; this
  ticket does it.
- Tickets 215 and 359 build the rest of Invoke on this slice.

## Done when

Each check fails first, before the change:

- **Unit:** schema-to-form, property-style, over every JSON Schema kind
  the served schemas use: string, number, integer, boolean, null,
  object with required and optional fields, array, enum, const, and
  unions (`anyOf` and `oneOf`), nested to a bounded depth, with coverage
  checks over the kinds. Each generated value that validates round-trips
  through the form. A planted twin that drops optional fields fails.
- **Integration:**
  - On memory: the probe sees the route, and a call sent from the form
    returns the method's result.
  - On Cloudflare-local: the same, in its own suite with its own
    throwaway server.
  - A connection without the route keeps decision 967's note.
- **Web walk:** at 1440 and 760, `c` on an existing counter opens the
  dialog. An invalid argument is refused before send, and a valid one
  calls once and shows the result.
- **Terminal walk:** at 80×24, the same on the terminal.
- **Parity:** both hosts show the same methods, form fields and result
  for one actor.
- The guide and the website's console pages describe it.

## Log

- 2026-12-31: filed by the console lead at the coordinator's request,
  once 459 landed. Tickets 215 and 359 keep the rest of Invoke.
