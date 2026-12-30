---
id: 372
title: "Console TUI: Explain (C22)"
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

Explain reads the history around a check or an attempt and explains it,
citing turns (`o-48213`'s 42✘), from Overview's cards, Checks and an attempt.
In the terminal it opens the agent pane already asking, and its cited turns are
links that open History at that turn (`Enter` on a citation). The model is
ticket 229's core Logic.

## Expected

- Explain per C22 from each entry point, as a terminal view of #229's Logic,
  hypotheses and the inconclusive answer drawn as cards.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #229 (the
  Explain Logic), #371 (the agent pane), #349 (History).
- The map's "Order to build" (`research/console-functionality.md`): step 6
  (diagnosis: C22).
- Web counterpart: #229. The Logic is #229's, in the core; this ticket is its
  terminal view.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 1, 2.
- Part of #187 (the umbrella).
- Map items: C22 (`research/console-functionality.md`).
- Guide sections: "7 Checks (C21, C22)"; "8 Agent (C33, C34)"; "The frame"
  ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `96-agent-hypotheses.txt`,
  `97-agent-inconclusive.txt`, `134-oncall-overview.txt`,
  `218-oncall-agent.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/explain.play.ts` (`OpenTuiPlay`, FFI-free): Explain
  from a check, an attempt and an Overview card opens the pane asking at once;
  `Enter` on a citation opens History at the turn.
- **Integration:** `test/integration/tui/explain.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: with a stub model endpoint, Explain on the shop's defect check
  reads the incident's history from the throwaway app and cites only turns a
  tool returned.
- **System:** `test/system/tui/explain.frames.ts` on Bun (#333): the hypotheses
  and inconclusive frames at 80×24 and 140 columns against
  `96-agent-hypotheses.txt` and `97-agent-inconclusive.txt`; a parity scenario
  for the hypotheses card and its citations (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
