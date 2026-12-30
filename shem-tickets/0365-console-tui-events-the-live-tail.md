---
id: 365
title: "Console TUI: Events, the live tail (C10)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:events` shows each delivery as it happens in Shem's wire names, filtered by
the query language, paused and resumed with `p`, rate-capped ("1 000 of 1 920",
32 wires/s shown). #189 builds its first slice on both hosts; this ticket
finishes the terminal's view: a virtualised `scrollbox` that holds its place
when paused, and the unsupported state where a provider has no stream. The
model is ticket 221's core Logic.

## Expected

- The tail per G-UI §5.3 as a terminal view of #221's Logic, within #378's frame
  budget at the cap.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #221 (the
  Events Logic), #199 (the query language).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes; its first slice is #189's).
- Web counterpart: #221. The Logic is #221's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #249 (richer events), #262 (Cluster: serve `events`),
  #264 (Cloudflare: a live tail without `--wrangler`), #265 (Golem: a live tail
  across actors): without a stream the tail polls `inspect` and marks what
  changed, except on Golem, where polling stays off and the unsupported state
  shows.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 28.
- Part of #187 (the umbrella).
- Map items: C10 (`research/console-functionality.md`).
- Guide sections: "Events (§5.3)"; "5.3 Events (C10)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `80-events-live.txt`,
  `81-events-paused.txt`, `103-unsupported.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/events.play.ts` (`OpenTuiPlay`, FFI-free): `p` pauses
  and holds the rows, resume releases them in order; the rate cap's count; the
  unsupported state never draws an empty table; the provider forms from #331's
  capability stub: no stream on Cluster before #262 (the tail polls `inspect`
  and marks what changed), Cloudflare local without `--wrangler` before #264,
  Golem before #265 (polling off, the unsupported state).
- **Integration:** `test/integration/tui/events.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: turns made by the test reach the tail in order; a filter keeps
  only its type; pausing loses nothing; the rows mounted stay within #378's
  count budget at the cap. The providers' own streams are tested with their
  tickets (#262, #264, #265) under `npm run properties`, each starting its own
  throwaway server through its package's harness.
- **System:** `test/system/tui/events.frames.ts` on Bun (#333): the live, paused
  and unsupported frames at 80×24 and 140 columns against `80-events-live.txt`,
  `81-events-paused.txt` and `103-unsupported.txt`; a parity scenario for the
  cap's count (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
