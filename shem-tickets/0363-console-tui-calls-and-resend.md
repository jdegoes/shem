---
id: 363
title: "Console TUI: Calls and resend (C8)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [509, 714, 720, 780, 784, 817, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:calls` lists every call the provider keeps (kind, target, handle, status,
stream, from, age); a call whose caller has gone reads "caller gone, still
running" (decision 509); `Enter` on a running call attaches and follows its
stream; `x` cancels, `Space` marks for a bulk cancel; an `Unavailable` or
`StoreRefused` call is resent with its original key, one row or as a job
(decisions 817, 818). The model is the core Logic of ticket 219; the terminal
needs its own columns at 80 columns, where the target and age stay and the
stream and from columns drop first.

## Expected

- The screen per G-UI §5.1 as a terminal view of #219's Logic, with the column
  drop order at 80 columns and a followed stream in a `scrollbox`.
- Resend's dialogs through #352 and, for an outage's rows, #366.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #219 (the Calls
  Logic). What reads the journal comes with #240 (a turn journal on `shem dev`,
  step 3), and resend after #352 and #366 (step 7).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes); resend with the writes, step 7.
- Web counterpart: #219. The Logic is #219's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #352 (the dialog frame), #366 (the bulk dialog), #251
  (server-side queries over actors and calls): without #251 a filter runs on the
  loaded page and says so.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 16, 41.
- Part of #187 (the umbrella).
- Map items: C8 (`research/console-functionality.md`).
- Guide sections: "Calls (§5.1)"; "5.1 Calls (C8)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `76-calls.txt`,
  `77-calls-attach.txt`, `126-calls-resend.txt`, `127-calls-gone.txt`,
  `191-calls-resend-plain.txt`, `285-bulk-resend-outage.txt`, and 4 more in the
  map's trace for C8.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/calls.play.ts` (`OpenTuiPlay`, FFI-free): `Enter`
  attaches only on a running call; the muted "caller gone" row keeps its word
  without colour; before #352 and #366 land, Resend is not offered and says it
  comes with writes; without #251 a filter says it ran on the loaded page; and
  `test/unit/tui/layout-calls.test.ts` (pure, over `src/tui/layout.ts`,
  decision 916): the column drop order at 80, 120 and 140 columns (stream and
  from drop first; target and age stay).
- **Integration:** `test/integration/tui/calls.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: the list matches `shem calls` on the throwaway app; attaching to
  a running stream shows its elements as they arrive. The gain's test,
  "resend" (an `Unavailable` call resent under its key is answered as the kept
  end, not run twice; an outage's rows resent as one job), lands with #352 and
  #366 as a `describe` block here.
- **System:** `test/system/tui/calls.frames.ts` on Bun (#333): the calls and
  attach frames at 80×24 and 140 columns against `76-calls.txt` and
  `77-calls-attach.txt`, and the resend frame (`126-calls-resend.txt`) once
  resend lands; a parity scenario for the call list (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
