---
id: 371
title: "Console TUI: the agent pane (C33, C34)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`a` opens the agent as the bottom third, or the right third at 140 columns or
more; `o` gives it the full height so a card fits at 80×24; `Tab` moves focus to
it when no input has focus. Its answers are boxed cards, `j` `k` between cards,
a card's actions its buttons (`Tab`, `Enter`), and no action key changes meaning
in the pane; `Esc` stops a running answer or tool call first, a second closes
the pane. Consent and per-action Allow, Ask or Deny (C34) are #231's; the
session, tools and citations are ticket 228's core Logic; this ticket is the
pane. Saved investigations are named by the file's path, not a link.

## Expected

- The pane per G-UI §8 for reads, as a terminal view of #228's Logic: cards,
  tool trace, citations, the token spend in its title, the consent and cost
  prompts inline, the setup form when not configured.
- #231's guardrails hold in the terminal's own process (#336), which has no
  backend in front of it: the agent's tool set holds no write tool, a write
  the model asks for is refused and shown as refused, nothing is sent before
  consent or under Deny, redacted paths are redacted wherever they appear (model
  requests, the tool trace, saved investigations, audit rows, logs, exports and
  copied commands), and the agent is off by default on a production
  connection.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #228 (the agent
  Logic), #231 (agent guardrails, redaction and consent), #199 (the query
  language), #340 (keys, focus and Esc).
- The map's "Order to build" (`research/console-functionality.md`): step 4 (the
  read-only agent).
- Web counterpart: #228. The Logic is #228's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #250 (actor status, for "show me all failed actors")
  and #251 (server-side queries): without #251 a query card counts the loaded
  page only and says so ("on 200 loaded of 1 912").
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 6, 39, 53, 63, 68.
- Part of #187 (the umbrella).
- Map items: C33, C34 (`research/console-functionality.md`).
- Guide sections: "Agent panel (§8)"; "8 Agent (C33, C34)"; "The frame" ("TUI":
  the agent pane); "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `93-agent-ask.txt`,
  `95-agent-ask-all.txt`, `99-agent-setup.txt`, `129-agent-consent.txt`,
  `217-agent-panel.txt`, `220-agent-stop-esc.txt`, and 17 more in the map's
  trace for C33, C34.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/agent-pane.play.ts` (`OpenTuiPlay`, FFI-free): `o`
  full height; `j` `k` move between cards; the first `Esc` stops a running
  answer, the second closes; consent asked before the first send; the agent off
  on a production connection until turned on;
  `test/unit/tui/layout-agent.test.ts` (pure, over `src/tui/layout.ts`): the
  pane is the bottom third below 140 columns and the right third at 140 or more;
  and `test/unit/tui/agent-guardrails.test.ts`: the tool set the terminal's
  session hands the model contains no write tool (checked against the core's
  command list), and a tool call naming a write is refused.
- **Integration:** `test/integration/tui/agent-pane.test.ts`, the TUI view over
  the real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop, with a stub model endpoint the test serves: "show me all failed
  actors" makes a query card whose actors are the throwaway app's defects; a
  tool that would wake many actors asks first; a scripted model answer that
  calls a write tool is refused and nothing changes in the app (`shem
  inspect`); nothing reaches the endpoint before consent or under Deny; with a
  path redacted, its value appears in none of: the endpoint's recorded
  requests, the tool trace, a saved investigation file, the audit rows, the
  console's log file, an export and a copied command.
- **System:** `test/system/tui/agent-pane.frames.ts` on Bun (#333): the ask,
  consent, setup and stop frames at 80×24 and 140 columns against
  `93-agent-ask.txt`, `129-agent-consent.txt`, `99-agent-setup.txt` and
  `220-agent-stop-esc.txt`; a parity scenario for a query card (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).

## Log

- 2026-12-31: the stub agent answer joins ticket 337's untrusted-text tests (its
  Done when's deferral).
