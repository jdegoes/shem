---
id: 370
title: "Console TUI: Checks (C21, C44)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [509, 512, 747, 784, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:checks` lists named rules with a severity, a count, matches and fixes
(Explain; a job; What-if and Edit for a request defect; a proposed hold); a
check's page lists its matching actors, where a write key acts on the focused
or marked rows. One job per target (decision 747): a fix whose targets a job
holds reads "Open j-0043", as use case 57 needs after a dropped connection.
Check export (C44) is the job service's (#227); the terminal shows its state on
a check's page and in Settings (#375). The engine is #277's and the screen's
model the core Logic of ticket 226.

## Expected

- The screen and a check's page per G-UI §7 as terminal views of #226's Logic,
  fixes per connection, the empty state, the export's last send shown.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #226 (the
  Checks Logic), #277 (the checks engine, the same step) and #345 (the Actors
  list). Check export (#227) is a gain, below.
- The map's "Order to build" (`research/console-functionality.md`): step 6
  (diagnosis: C21, C44).
- Web counterpart: #226. The Logic is #226's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #366 (the bulk dialog), #250 (actor status), #240 (a
  turn journal), #258 (code revisions), #372 (Explain), #346 (defects by
  cause), #227 (check export: until it lands a check's page and Settings say
  "no export configured"):
  each fix it lacks is left out with its reason, never offered and refused. On
  Golem and Cloudflare checks refresh by hand (`R`) or on a capped interval and
  say when they last ran (C11).
- Owns `test/system/tui/checks.frames.ts` (decision 916); #277's own system
  tier is its core harness file, not this one.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 57, 61, 74.
- Part of #187 (the umbrella).
- Map items: C21, C44 (`research/console-functionality.md`).
- Guide sections: "Checks (§7)"; "7 Checks (C21, C22)"; "10 Settings"; "The
  frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `91-checks.txt`,
  `134-oncall-overview.txt`, `213-checks-unanswered.txt`,
  `291-check-fix-job-cluster.txt`, `292-check-fix-open-job.txt`,
  `301-checks-local.txt`, `221-settings-check-export.txt`, and 3 more in the
  map's trace for C21, C44.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/checks.play.ts` (`OpenTuiPlay`, FFI-free): fixes
  offered per connection (no job where none can run, from #331's capability
  stub); each fix it lacks left out with its reason; "Open j-0043" when a job
  holds the targets; the matching list takes the write keys; on Golem and
  Cloudflare (the stub) the page says when the checks last ran and `R`
  refreshes; before #227 the export reads "no export configured".
- **Integration:** `test/integration/tui/checks.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: the shop's defect check counts 23 on the throwaway app; its fix
  makes one job; offered again it opens that job. The gain's test, "export"
  (the export's test send reaches a local webhook the test starts, and its last
  send shows on the page), lands with #227 as a `describe` block here.
- **System:** `test/system/tui/checks.frames.ts` on Bun (#333): the checks,
  unanswered, fix-job and open-job frames at 80×24 and 140 columns against
  `91-checks.txt`, `291-check-fix-job-cluster.txt` and
  `292-check-fix-open-job.txt`; a parity scenario for the counts (added to
  #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
