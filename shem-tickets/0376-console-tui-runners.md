---
id: 376
title: "Console TUI: Runners (C47)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 793, 799, 819, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:runners` shows the processes serving a connection: each runner's process,
protocol, running revision and last lease, and `· gone` in muted text once the
provider judges its lease ended; memory and SQLite have one, the console's own
process; on Golem and Cloudflare "Runners are the provider's". On Effect Cluster
over one SQLite file a runner's lease is its process's life (decision 819), and
Cluster runs on one node only (decision 799): a runner reads gone when its
process has ended, not after a fixed time. (The guide and the map said "older
than 10 s", the caller lease; they now follow decision 819.) The model is
the core Logic of ticket 234.

The mocks are closed and still say "past 10 s"; where they differ, decision
819 wins over the mocks: a runner counts as gone when its process ends.

## Expected

- The screen per G-UI §11 as a terminal view of #234's Logic, a lease's age
  updated live without moving the cursor.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #234 (the
  Runners Logic). The runners' listing (#259) is a gain, below.
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes).
- Web counterpart: #234. The Logic is #234's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #259 (list the runners serving an application, with
  their leases) and #258 (serve each actor's code revision): without #259 the
  screen shows the console's own process on memory and SQLite and the marked
  unsupported state elsewhere; without #258 no revision is shown.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 35, 75.
- Part of #187 (the umbrella).
- Map items: C47 (`research/console-functionality.md`).
- Guide sections: "Runners (§11)"; "11 Runners (C47)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `278-runners.txt`,
  `279-runners-none.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/runners.play.ts` (`OpenTuiPlay`, FFI-free): before
  #259, the console's own process on memory and SQLite and the marked
  unsupported state on Cluster (#331's capability stub); the provider's-runners
  state on Golem and Cloudflare; with a listing from the stub, `· gone` for a
  runner whose lease the listing marks ended, without colour, and the age
  updates without moving the cursor.
- **Integration:** `test/integration/tui/runners.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: the one runner is the app's process. The gain's test lands with
  #259 as a `describe` block here, under `npm run properties`: two runner
  processes over one SQLite file on one node, started by the test through
  `code/shem-cluster`'s harness as a throwaway server; when the test kills one,
  it reads gone, and the other keeps its shards (decision 819).
- **System:** `test/system/tui/runners.frames.ts` on Bun (#333): the runners and
  none frames at 80×24 and 140 columns against `278-runners.txt` and
  `279-runners-none.txt`; a parity scenario for the runner list (added to
  #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
