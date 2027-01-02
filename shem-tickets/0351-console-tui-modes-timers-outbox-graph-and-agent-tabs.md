---
id: 351
title: "Console TUI: Modes, Timers, Outbox, Graph and Agent tabs (C9, C16, C18, C19)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2027-01-01
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The remaining detail tabs (`research/console-interaction-guide.md`, "4.3 Modes
(C16)", "4.5 Timers, Outbox, Graph (C9, C18)", "4.15 Agent tab (C19)"): Modes
in the terminal is a boxed diagram with the path as a list beneath; Timers,
Outbox and Graph as lists and a text graph; the Agent tab for harness actors.
The web builds them in #207; a tab a provider cannot fill says why (Cluster's
timers in `inspect` are a gap).

## Expected

- Each tab over #207's Logic, in text: the modes diagram and its path list
  (which a screen reader reads, use case 55), timers with cancel, outbox, the
  neighbour graph, the agent's transcript.
- A tab the connection cannot fill says why, from the capability map.

## Plan

- After #347; needs #207 (the tabs' Logic). A timer's cancel comes with
  #216 (step 7), and the views that read the journal with #240 (step 3).
- Step 2 (Timers, Outbox) and 8 (Modes, Graph, Agent: the pictures) of the map's
  "Order to build" (`research/console-functionality.md`).
- Web counterpart: #207; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events), #263 (timers in `inspect`). Until then: Cluster's Timers tab
  says timers are not in its `inspect`.
- Map items: C9, C16, C18, C19 (`research/console-functionality.md`).
- Guide sections: "Modes tab (§4.3)"; "Timers, Outbox and Graph tabs (§4.5)";
  "Agent tab (§4.15)" (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  24, 25, 27, 37, 55, 56.
- TUI mock frames (`console/mocks/tui/frames/`): `53-modes.txt`,
  `270-modes-path-list.txt`, `56-timers.txt`, `57-outbox.txt`, `58-graph.txt`,
  `05-graph-static.txt`, `59-agent-tab.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/tabs.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  each tab's keys, the path list under the modes diagram, a timer's cancel
  opening its dialog or, before #216, showing disabled with its reason; a tab
  the capability map cannot fill says why.
- **Integration:** `test/integration/tui/tabs.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app: the
  seed's order modes and its path, a timer set by the test, the outbox of a
  seeded send, the support harness actor's transcript; Cluster's Timers gap,
  played by #331's capability stub, says timers are not in its `inspect` until
  #263 (whose gain lands as `describe("cluster timers")`).
- **System:** `test/system/tui/tabs.frames.ts` (the real TUI on Bun under a pty,
  per #333): each tab at 80×24 and 140 columns; the Cluster timers gap. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Modes, Timers, Outbox, Graph and Agent tabs, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2027-01-01: handed the spend reader by ticket 551. The terminal's
  Agent tab reads the budget through the same core reader,
  `LoadSpend` in `src/core/actor-tabs.ts`, and draws `tabScreenOf`'s
  `budget` (its `bars`, one per running prompt, or its `text` and
  `why`). `x` passes `spendText` in the Interrupt dialog's Spend row,
  as the web does (decision 1290).
- 2027-01-01: handed the static graph reader by ticket 550. The
  terminal's Graph tab reads the type's static graph through the same
  core reader, `LoadGraph` in `src/core/actor-tabs.ts`, which asks
  `GET /<actor>?permissions`. It draws `tabScreenOf`'s `statics` (from
  `staticGraphOf`): the caption, the four kinds each with its label
  and names or its `none`, or the `note` with its tone while it is
  read or where it cannot be. Draw it beside the neighbours, as the
  web does (decision 1267).
