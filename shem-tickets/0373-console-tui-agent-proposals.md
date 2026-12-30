---
id: 373
title: "Console TUI: agent proposals (C33)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915]
resolution: null
closed_by: null
---

## Problem

Every write the agent proposes is a card in the pane with Review, Edit first
and Dismiss as its buttons; Review opens the operation's own dialog,
confirmed as the user's write and audited as "proposed by the agent"; the user
steers it as they go. At 80×24 the card is read whole with `o` (use case 68).
The model is the core Logic of ticket 230.

## Expected

- Proposals per G-UI §8 for every write and job as a terminal view of #230's
  Logic, Review opening the dialog of #352's family with the proposal filled in.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #230 (the
  proposals Logic), #371 (the agent pane), #352 (the dialog frame), #231 (agent
  guardrails).
- The map's "Order to build" (`research/console-functionality.md`): step 8
  (proposals).
- Web counterpart: #230. The Logic is #230's, in the core; this ticket is its
  terminal view.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 8, 68, 70.
- Part of #187 (the umbrella).
- Map items: C33 (`research/console-functionality.md`).
- Guide sections: "8 Agent (C33, C34)"; "Flows" ("On call: the 23 defects");
  "The frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `94-agent-proposal.txt`,
  `142-oncall-consent.txt`, `218-oncall-agent.txt`, `261-agent-by-cause.txt`,
  `263-agent-by-cause-typed.txt`, `271-agent-steer.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/proposals.play.ts` (`OpenTuiPlay`, FFI-free): Review
  opens the operation's dialog with the proposal's values; Dismiss writes
  nothing; a card built from untrusted text carries its warning.
- **Integration:** `test/integration/tui/proposals.test.ts`, the TUI view over
  the real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: with a stub model endpoint, a proposed retry job reviewed and
  confirmed makes one job against the throwaway app, audited as proposed by the
  agent.
- **System:** `test/system/tui/proposals.frames.ts` on Bun (#333): the proposal
  and steer frames at 80×24 (with `o`) and 140 columns against
  `94-agent-proposal.txt` and `271-agent-steer.txt`; a parity scenario for the
  proposal card (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
