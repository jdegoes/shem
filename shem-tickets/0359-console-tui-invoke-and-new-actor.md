---
id: 359
title: "Console TUI: Invoke and New actor (C23)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 817, 915, 916]
resolution: null
closed_by: null
---

## Problem

`c` opens Invoke in the terminal: a form drawn from the method's argument and
key Schemas (call, trigger, submit, or schedule `--at`), a streamed answer
followed in the dialog, a fork marked live, a held actor's call queued as a
trigger, and New actor (`c` on Actors with no row) as get-or-create by key
(decision 817). The dialog's model, guard and printed `shem call` are #215's
core Logic; the terminal draws them with OpenTUI's `input`, `select` and
`textarea` elements, where a focused field takes every printable key until `Esc`
(`whileTyping`).

## Expected

- The Invoke and New actor dialogs per G-UI §4.12 as terminal views of #215's
  Logic: fields reached by `Tab`, a JSON argument edited in a `textarea`, the
  streamed answer in a `scrollbox` that holds its place while elements arrive.
- The held and fork variants drawn with the terminal's glyphs (`‖ held`,
  `↪ fork`), and the printed command copied with `y` (OSC 52, #352).
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #352 (the
  dialog frame), #358 (What-if and the reach), #340 (keys, focus and Esc).
- The map's "Order to build" (`research/console-functionality.md`): step 7
  (writes: C23 first, with C31).
- Web counterpart: #215. The Logic is #215's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #248 (serve an implementation's state Schema), #254
  (hold and resume an actor): without them the form is the raw JSON field marked
  "no Schema served", and a held actor's call is refused with its reason.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 20, 23.
- Part of #187 (the umbrella).
- Map items: C23 (`research/console-functionality.md`).
- Guide sections: "Invoke dialog (§4.12)"; "4.12 Invoke (C23)"; "Keys"; "The
  frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `07-invoke-held-fork.txt`,
  `08-invoke-held-trigger.txt`, `68-invoke.txt`, `167-invoke-held.txt`,
  `180-invoke-queued.txt`, `295-invoke-live-fork.txt`,
  `299-new-actor-exists.txt`, and 8 more in the map's trace for C23.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/invoke.play.ts` (`OpenTuiPlay`, FFI-free): the form
  takes printable keys while a field has focus and `Esc` leaves it first; `Tab`
  order; the held variant names the queue; New actor on an existing key reads
  "exists: this calls it"; the degraded states before their gains: with no
  Schema served (#331's capability stub) the form is the raw JSON field marked
  "no Schema served", and a held actor's call is refused with its reason; the
  copied `shem call` shell-quotes an untrusted key or argument (spaces, quotes,
  `$(...)`, `;`, a newline) so it stays one argument.
- **Integration:** `test/integration/tui/invoke.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: a call made from the dialog lands in the throwaway app (`shem
  inspect` shows the turn); a streamed answer arrives element by element; New
  actor on an existing key creates nothing; the copied command, run by the test
  in a shell, calls exactly the actor whose key is `o-1; touch pwned` and
  creates no file. The gains' tests land with their tickets in this file's
  `describe` blocks: "Schema form" with #248, "held actor queues a trigger" with
  #254.
- **System:** `test/system/tui/invoke.frames.ts` on Bun (#333): the invoke,
  held-trigger and New actor frames at 80×24 and 140 columns, matched on their
  facts against `68-invoke.txt`, `08-invoke-held-trigger.txt` and
  `299-new-actor-exists.txt`; a parity scenario for the invoke result (added to
  #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).

## Log

- 2026-12-31: ticket 461 builds Invoke's first slice: a call to a method
  of an existing actor from Shem's served method list (ticket 459), in
  208's frame, on both hosts. This ticket builds the rest on it.
