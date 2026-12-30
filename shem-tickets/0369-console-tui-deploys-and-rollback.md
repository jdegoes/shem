---
id: 369
title: "Console TUI: Deploys and rollback (C20)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [514, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:deploys` lists versions newest first with their revision and the handlers that
changed; rollback, where the provider has deployments (Cloudflare, code only;
Golem, decision 514), first shows the actors the older code cannot read and
What-if of sample inputs on it, and on production asks for the typed version.
The model is the core Logic of ticket 225. The rollback preview runs the older
module's code, so in the terminal it runs in a child process that holds neither
the connection's token nor the model's key: the console's process passes it the
sample inputs and states as data and reads its answers back.

## Expected

- The screen, a version's detail and the rollback dialog per G-UI §6 as terminal
  views of #225's Logic, with each provider's state (none on SQLite and memory,
  `246-deploys-local.txt`, a marked state, not an empty list).
- The rollback preview's child process gets no token and no model key, in its
  environment, its arguments or a file it can read.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #225 (the
  Deploys Logic).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes); rollback with the writes, step 7.
- Web counterpart: #225. The Logic is #225's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #352 (the dialog frame), #353 (Retry), #240 (a turn
  journal on `shem dev`), #250 (actor status, with the code revision), #258
  (serve each actor's code revision), #358 (What-if and the reach): without them
  the rollback preview lists what it cannot check. SQLite and memory have no
  deployments (inherent), and say so.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 4, 19, 36.
- Part of #187 (the umbrella).
- Map items: C20 (`research/console-functionality.md`).
- Guide sections: "Deploys (§6)"; "6 Deploys (C20)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `90-deploys.txt`,
  `111-staging-rollback.txt`, `244-deploys-golem.txt`,
  `245-deploys-cluster.txt`, `246-deploys-local.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/deploys.play.ts` (`OpenTuiPlay`, FFI-free): the
  list's order and changed handlers; the rollback dialog's typed version on
  production; the "no deployments" state on SQLite and memory; the per-provider
  forms (Cloudflare code only, Golem, Cluster) from #331's capability stub; the
  rollback preview lists what it cannot check until #240, #250, #258 and #358
  land.
- **Integration:** `test/integration/tui/deploys.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: the screen shows the local "no deployments" state and offers no
  rollback; and `test/integration/tui/rollback-child.test.ts`: the preview's
  child process, started over an older module copied into the test's folder,
  answers What-if of a sample input, and its environment (read from the child
  itself) and its argv contain neither the token nor the model key the test set.
  Under `npm run properties`, a provider with deployments (Cluster through
  `code/shem-cluster`'s harness, Cloudflare local on Miniflare through
  `code/shem-cloudflare`'s), each started by the test as a throwaway server:
  the list matches its deployments and a rollback preview runs.
- **System:** `test/system/tui/deploys.frames.ts` on Bun (#333): the deploys,
  rollback and per-provider frames at 80×24 and 140 columns against
  `90-deploys.txt`, `111-staging-rollback.txt` and `246-deploys-local.txt`; a
  parity scenario for the version list (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
